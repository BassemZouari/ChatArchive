import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { findNodeAtLocation, parseTree, type Node } from "jsonc-parser";
import { verifyOfficial, strictJson, recordPath, parseConversationFile } from "./importer";
import { verifyLegacy } from "./legacy-migration";
import { externalDirectory, digest } from "./legacy-evidence";
import { LIMITS } from "./source";
import type { NormalizedConversation, NormalizedMessage } from "../core/types";

export type Provenance = { archiveId: string; sourceFile: string; sourceOrdinal: number | null; sourceSha256: string; recordSha256: string; acquisition?: import("./importer").OfflineManifest["acquisition"] };
type Projection = { path: string; sha256: string };
type Entry = { id: string; projection: Projection; provenance: Provenance; legacyBase?: string };
/** sourceMetadataSupplied: the record came from official or native third-party JSON whose source fields are retained in the projection. */
export type ArchiveRecord = { conversation: NormalizedConversation; provenance: Provenance; sourceMetadataSupplied?: boolean; originalToken: (field: string, nodeId?: string) => string | null };
type Summary = { acquisition?: import("./importer").OfflineManifest["acquisition"]; kind: string; archiveId: string; conversationStatus: "source_reconciled" | "partial"; accountCompleteness: "unknown"; counts: Record<string, number>; warnings: unknown[]; assetCompleteness: string; auxiliaryStatus: string; unresolved: unknown[] };

async function checkedText(root: string, relative: string, hash: string, max = LIMITS.fileBytes): Promise<string> {
  const filename = path.join(root, relative);
  const info = await lstat(filename);
  if (!info.isFile() || info.isSymbolicLink() || info.size > max) throw new Error("Unsafe evidence file");
  const bytes = await readFile(filename);
  if (bytes.length !== info.size || digest(bytes) !== hash) throw new Error("Evidence changed");
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/** Verify the supplied snapshot once, then read one projection and source record at a time. */
export async function openArchive(input: string): Promise<{root: string; summary: Summary; records: (id?: string) => AsyncGenerator<ArchiveRecord>}> {
  const root = await externalDirectory(input);
  const official = await lstat(path.join(root, "archive.json")).then(() => true, error => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  });
  let entries: Entry[];
  let summary: Summary;
  let legacyFiles: Map<string, string> | undefined;
  let legacyWorkspace = "";
  if (official) {
    const manifest = await verifyOfficial(root);
    const sourceHashes = new Map(manifest.sourceFiles.map(f => [f.name, f.sha256]));
    entries = manifest.records.flatMap(row => row.status === "valid" && row.conversationId && row.projection ? [{
      id: row.conversationId, projection: row.projection, provenance: {
        archiveId: manifest.snapshotId, sourceFile: row.sourceFile, sourceOrdinal: row.ordinal,
        sourceSha256: sourceHashes.get(row.sourceFile)!, recordSha256: row.recordSha256,
        ...(manifest.acquisition?{acquisition:manifest.acquisition}:{}),
      },
    }] : []);
    summary = { kind: manifest.kind, ...(manifest.acquisition ? { acquisition: manifest.acquisition } : {}), archiveId: manifest.snapshotId, conversationStatus: manifest.conversationStatus,
      accountCompleteness: "unknown", counts: manifest.counts,
      warnings: [...manifest.sourceWarnings, ...manifest.sourceFiles.filter(f => f.status !== "parsed").map(f => ({ sourceFile: f.name, status: f.status }))],
      assetCompleteness: manifest.assetCompleteness, auxiliaryStatus: manifest.accountArtifacts,
      unresolved: manifest.records.filter(r => r.status !== "valid" && r.status !== "duplicate").map(r => ({
        conversationId: r.conversationId, sourceFile: r.sourceFile, sourceOrdinal: r.ordinal, status: r.status, findings: r.findings,
      })) };
  } else {
    const plan = await verifyLegacy(root);
    legacyWorkspace = plan.workspaceFingerprint;
    legacyFiles = new Map(plan.files.map(f => [f.path, f.sha256]));
    entries = plan.records.flatMap(row => row.status === "validated" && row.logicalKey && row.sourceBase && row.projection ? [{
      id: row.logicalKey.slice(plan.workspaceFingerprint.length + 1), projection: row.projection, legacyBase: row.sourceBase,
      provenance: { archiveId: plan.planId, sourceFile: row.sourceBase, sourceOrdinal: null, sourceSha256: "", recordSha256: "" },
    }] : []);
    summary = { kind: plan.kind, archiveId: plan.planId, conversationStatus: plan.conversationStatus, accountCompleteness: "unknown",
      counts: { validated: entries.length, unresolved: plan.records.length - entries.length },
      warnings: plan.findings, assetCompleteness: "see_verified_legacy_evidence", auxiliaryStatus: plan.auxiliaryStatus,
      unresolved: plan.records.filter(r => r.status !== "validated") };
  }
  async function* records(id?: string): AsyncGenerator<ArchiveRecord> {
    let cachedName = "";
    let cachedText = "";
    let ranges: {start: number; end: number}[] = [];
    for (const entry of entries) {
      if (id !== undefined && entry.id !== id) continue;
      if (entry.projection.path !== (entry.legacyBase ? "records/id-" + digest(legacyWorkspace + "/" + entry.id) + ".json" : recordPath(entry.id))) throw new Error("Invalid projection identity");
      const conversation = JSON.parse(await checkedText(root, entry.projection.path, entry.projection.sha256, LIMITS.recordBytes * 8)) as NormalizedConversation;
      if (conversation.conversationId !== entry.id || conversation.logicalKey !== (entry.legacyBase ? legacyWorkspace : summary.archiveId) + "/" + entry.id) throw new Error("Projection identity mismatch");
      let raw: string;
      let provenance = entry.provenance;
      if (entry.legacyBase && legacyFiles) {
        const markerName = entry.legacyBase + "/raw-complete.json";
        const markerHash = legacyFiles.get(markerName)!;
        const marker = strictJson(await checkedText(root, "evidence/" + markerHash, markerHash)) as {detailPath: string; detailHash: string};
        const hash = legacyFiles.get(marker.detailPath);
        if (!hash || hash !== marker.detailHash) throw new Error("Missing raw evidence");
        raw = await checkedText(root, "evidence/" + hash, hash);
        provenance = { ...provenance, sourceFile: marker.detailPath, sourceSha256: hash, recordSha256: hash };
      } else {
        if (cachedName !== provenance.sourceFile) {
          cachedText = await checkedText(root, "source/" + provenance.sourceFile, provenance.sourceSha256);
          ranges = [];
          parseConversationFile(cachedText, summary.kind==="chatarchive-pionxzh-snapshot"?"pionxzh":"official", ranges);
          cachedName = provenance.sourceFile;
        }
        const range = ranges[provenance.sourceOrdinal!];
        if (!range) throw new Error("Missing source ordinal");
        raw = cachedText.slice(range.start, range.end);
        if (digest(raw) !== provenance.recordSha256) throw new Error("Source record mismatch");
      }
      const tree: Node | undefined = parseTree(raw);
      if (!tree) throw new Error("Missing original record");
      // Build the mapping index lazily: list/search need only conversation timestamps.
      // A linear property lookup for every message otherwise makes long graph exports quadratic.
      let messageNodes: Map<string, Node> | undefined;
      yield { conversation, provenance, sourceMetadataSupplied: entry.legacyBase === undefined, originalToken(field, nodeId) {
        let node: Node | undefined;
        if (nodeId === undefined) {
          node = findNodeAtLocation(tree, [field]);
        } else {
          if (!messageNodes) {
            messageNodes = new Map();
            for (const property of findNodeAtLocation(tree, ["mapping"])?.children ?? []) {
              const [key, value] = property.children ?? [];
              if (key && typeof key.value === "string" && value) {
                const message = findNodeAtLocation(value, ["message"]);
                if (message) messageNodes.set(key.value, message);
              }
            }
          }
          const message = messageNodes.get(nodeId);
          node = message ? findNodeAtLocation(message, [field]) : undefined;
        }
        return node ? raw.slice(node.offset, node.offset + node.length) : null;
      }};
    }
  }
  return { root, summary, records };
}

export function messageText(message: NormalizedMessage): string {
  return message.parts.flatMap(part => typeof part.text === "string" ? [part.text] : []).join("\n");
}

export function timestamp(seconds: number | null, originalJson: string | null) {
  const date = seconds === null ? null : new Date(seconds * 1000);
  return { originalJson, unixSeconds: seconds, utc: date && Number.isFinite(date.getTime()) ? date.toISOString() : null };
}

export function conversationView(record: ArchiveRecord) {
  const c = record.conversation;
  const metadata=c.extensions.chatgpt as Record<string,unknown>;
  const exposed=record.provenance.acquisition !== undefined || record.sourceMetadataSupplied === true;
  const sourceMetadata=exposed ? Object.fromEntries(["gizmo_id","gizmo_type","conversation_template_id","is_archived","is_starred","pinned_time"].filter(key=>Object.hasOwn(metadata,key)).map(key=>[key,metadata[key]])) : undefined;
  return { conversationId: c.conversationId, logicalKey: c.logicalKey, title: c.title, validationStatus: "validated",
    created: timestamp(c.createTime, record.originalToken("create_time")),
    updated: timestamp(c.updateTime, record.originalToken("update_time")),
    currentNodeId: c.currentNodeId, messageCount: c.messages.length, provenance: record.provenance,
    ...(exposed?{sourceMetadata}:{}) };
}

export function messageView(record: ArchiveRecord, m: NormalizedMessage) {
  return { ...conversationView(record), messageId: m.id, nodeId: m.nodeId, parentNodeId: m.parentId, childNodeIds: m.childIds,
    role: m.role, selected: m.selected, messageCreated: timestamp(m.createTime, record.originalToken("create_time", m.nodeId)),
    messageUpdated: timestamp(m.updateTime, record.originalToken("update_time", m.nodeId)), content: messageText(m), parts: m.parts };
}
