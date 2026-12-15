import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, opendir, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { strictJson, type RecordRange } from "../core/strict-json";
export { strictJson } from "../core/strict-json";
import { graphFindings } from "../chatgpt/capture";
import { parseConversationDetail } from "../chatgpt/envelopes";
import { normalizeConversation } from "../chatgpt/normalize";
import { isJsonObject, stableStringify } from "../core/json";
import { prettyJson } from "../core/serialization";
import type { JsonValue } from "../core/types";
import { copySources, scanSources, LIMITS, type SourceFile, type SourceKind, type SourceSelection } from "./source";
import { canonicalDirectory, within } from "./legacy-evidence";

export type ImportStatus = "valid" | "incomplete" | "invalid" | "unsupported" | "duplicate" | "conflict";
interface RecordEvidence {
  sourceFile: string;
  ordinal: number;
  conversationId: string | null;
  recordSha256: string;
  status: ImportStatus;
  findings: string[];
  projection?: { path: string; sha256: string };
}
interface FileEvidence extends SourceFile {
  recordCount: number | null;
  status: "parsed" | "unsupported_or_invalid";
}
const OFFICIAL_COLON_ROOT_RULES = "official-colon-null-root-v1" as const;

export interface OfflineManifest {
  schemaVersion: 1;
  kind: "chatarchive-official-snapshot" | "chatarchive-pionxzh-snapshot";
  acquisition?: { exporter: "pionxzh/chatgpt-exporter"; exporterVersion: null; attribution: "user_declared"; coverage: "supplied_graphs_only" };
  snapshotId: string;
  projectionRules?: typeof OFFICIAL_COLON_ROOT_RULES;
  accountCompleteness: "unknown";
  assetCompleteness: "not_imported";
  accountArtifacts: "not_imported";
  scope: "supplied_conversation_files_only";
  conversationStatus: "source_reconciled" | "partial";
  sourceFiles: FileEvidence[];
  sourceWarnings: string[];
  records: RecordEvidence[];
  counts: Record<ImportStatus, number>;
}
const digest = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");

export function recordPath(id: string): string {
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(id)) throw new Error("Unsupported conversation identity");
  return "records/id-" + digest(id) + ".json";
}

function classifyGraph(findings: string[], current: string | null): ImportStatus {
  if (findings.some(code => !/^(?:parent_missing:|child_missing:|current_node_missing$|root_missing$|mapping_empty$)/.test(code))) return "invalid";
  return findings.length || current === null ? "incomplete" : "valid";
}

export function parseConversationFile(text:string, kind:SourceKind, ranges:RecordRange[]): unknown {
  const value=strictJson(text,LIMITS.depth,ranges);
  if(kind==="pionxzh" && isJsonObject(value)) {
    const start=text.search(/\S/);
    ranges.push({start,end:text.trimEnd().length});
    return [value];
  }
  return value;
}
const pionAcquisition = {exporter:"pionxzh/chatgpt-exporter",exporterVersion:null,attribution:"user_declared",coverage:"supplied_graphs_only"} as const;
// Bound the in-place read to the previously selected size. The same digest
// comparison applies to copied import inputs and existing source evidence.
async function readSelectedSource(root: string, file: SourceFile): Promise<Buffer> {
  const filename = path.join(root, file.name);
  const info = await lstat(filename);
  if (!info.isFile() || info.isSymbolicLink() || info.size !== file.bytes) throw new Error("Source changed before parsing");
  const bytes = Buffer.allocUnsafe(file.bytes);
  let offset = 0;
  for await (const chunk of createReadStream(filename)) {
    if (offset + chunk.length > bytes.length) throw new Error("Source changed before parsing");
    chunk.copy(bytes, offset);
    offset += chunk.length;
  }
  if (offset !== bytes.length || digest(bytes) !== file.sha256) throw new Error("Source changed before parsing");
  return bytes;
}

type Emit = (relative: string, bytes: Uint8Array) => void | Promise<void>;

/** Reconstruct every projection and the manifest using one shared algorithm.
 * Import writes the exact bytes; verification records their expected hashes. */
async function reconstructSnapshot(selection: SourceSelection, sourceRoot: string, kind: SourceKind, emit: Emit, allowOfficialColonRoot: boolean): Promise<OfflineManifest> {
  const snapshotId = digest(prettyJson(kind==="official"?selection.files:{kind,files:selection.files}));
  const records: RecordEvidence[] = [];
  const sources: FileEvidence[] = [];
  const firstById = new Map<string, RecordEvidence>();
  const pathOwners = new Map<string, string>();
  let projectionBytes = 0;
  let usedOfficialColonRoot = false;
  for (const file of selection.files) {
    let source: unknown;
    let sourceText: string;
    const ranges: RecordRange[] = [];
    const bytes = await readSelectedSource(sourceRoot, file);
    try {
      sourceText = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      source = parseConversationFile(sourceText, kind, ranges);
    } catch {
      sources.push({ ...file, recordCount: null, status: "unsupported_or_invalid" });
      continue;
    }
    if (!Array.isArray(source)) {
      sources.push({ ...file, recordCount: null, status: "unsupported_or_invalid" });
      continue;
    }
    if (ranges.length !== source.length) throw new Error("Source record range mismatch");
    if (records.length + source.length > LIMITS.records) throw new Error("Conversation record limit exceeded");
    sources.push({ ...file, recordCount: source.length, status: "parsed" });
    for (const [ordinal, item] of source.entries()) {
      const range = ranges[ordinal]!;
      const rawText = sourceText.slice(range.start, range.end);
      const row: RecordEvidence = {
        sourceFile: file.name, ordinal, conversationId: null, recordSha256: digest(rawText),
        status: "unsupported", findings: [],
      };
      records.push(row);
      if (!isJsonObject(item)) { row.findings.push("not_an_object"); continue; }
      const id = item.id ?? item.conversation_id;
      if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,256}$/.test(id) ||
          (item.id !== undefined && item.conversation_id !== undefined && item.id !== item.conversation_id)) {
        row.status = "invalid"; row.findings.push("invalid_or_conflicting_identity"); continue;
      }
      row.conversationId = id;
      const first = firstById.get(id);
      if (first) {
        if (first.recordSha256 !== row.recordSha256) {
          first.status = "conflict";
          first.findings.push("conflicting_source_record");
          row.status = "conflict"; row.findings.push("conflicting_source_record");
        } else {
          row.status = first.status === "conflict" ? "conflict" : "duplicate";
          row.findings.push("repeated_source_record");
        }
        continue;
      }
      firstById.set(id, row);
      if (Buffer.byteLength(rawText) > LIMITS.recordBytes) {
        row.findings.push("record_size_limit");
        continue;
      }
      if (!isJsonObject(item.mapping)) { row.findings.push("unsupported_graph_shape"); continue; }
      let detail;
      try {
        // Official exports may encode every edge only on the child node. Do not
        // repair explicit or mixed child arrays: those still require reciprocity.
        // Derived sibling lists follow deterministic JavaScript property enumeration order.
        const entries = Object.entries(item.mapping);
        const parentOnly = kind === "official" && entries.length > 0 && entries.every(([, node]) =>
          isJsonObject(node) && !Object.hasOwn(node, "children") && Object.hasOwn(node, "parent") && Object.hasOwn(node, "message"));
        let mapping = item.mapping;
        if (parentOnly) {
          const children = new Map<string, string[]>(entries.map(([key]) => [key, []]));
          for (const [key, node] of entries) {
            if (isJsonObject(node) && typeof node.parent === "string") children.get(node.parent)?.push(key);
          }
          mapping = Object.fromEntries(entries.map(([key, node]) => [key, { ...(node as Record<string, unknown>), children: children.get(key)! }]));
        }
        detail = parseConversationDetail({ ...item, mapping, title: item.title ?? null, current_node: item.current_node ?? null }, { officialParentOnlyRoot: parentOnly && allowOfficialColonRoot });
        if (parentOnly) {
          row.findings.push("children_derived_from_parent");
          // Record the changed projection rules only when the relaxed parser
          // actually accepts an identifier that the legacy rules reject.
          if (allowOfficialColonRoot && entries.some(([key]) => key.includes(":"))) usedOfficialColonRoot = true;
        }
      } catch {
        row.status = "invalid"; row.findings.push("invalid_record_envelope"); continue;
      }
      const graph = graphFindings(detail);
      row.status = classifyGraph(graph, detail.current_node);
      row.findings.push(...graph.map(code => code.split(":")[0]!));
      if (detail.current_node === null) row.findings.push("selected_path_unknown");
      if (detail.create_time === null) row.findings.push("creation_time_unknown");
      if (detail.update_time === null) row.findings.push("modification_time_unknown");
      const projected = normalizeConversation(detail, {
        logicalKey: snapshotId + "/" + id, conversationId: id, title: detail.title,
        createTime: detail.create_time, updateTime: detail.update_time, memberships: [], listingHashes: [],
      }, snapshotId, (left, right) => left < right ? -1 : left > right ? 1 : 0);
      // Reuse the legacy normalizer as a projection, not evidence of workspace identity.
      const normalized = { ...projected, provider: kind==="official"?"chatgpt-official-export":"chatgpt-pionxzh-export", workspaceFingerprint: null,
        sourceSnapshotId: snapshotId, sourceFile: file.name, sourceOrdinal: ordinal, sourceRecordSha256: row.recordSha256 };
      // The normalizer produces JSON data from validated JSON, with no custom
      // serializers. stableStringify already drops absent object fields and
      // applies JSON encoding. Avoid another full stringify/parse clone.
      const bytes = Buffer.from(stableStringify(normalized as unknown as JsonValue) + "\n");
      projectionBytes += bytes.length;
      if (bytes.length > LIMITS.recordBytes * 8 || projectionBytes > LIMITS.projectionBytes) throw new Error("Derived projection size limit exceeded");
      const relative = recordPath(id);
      if (pathOwners.has(relative)) throw new Error("Record path identity collision");
      pathOwners.set(relative, id);
      await emit(relative, bytes);
      row.projection = { path: relative, sha256: digest(bytes) };
    }
  }
  for (const row of records) {
    if (row.conversationId && firstById.get(row.conversationId)?.status === "conflict" && row.status !== "conflict") {
      row.status = "conflict"; row.findings.push("conflicting_source_record");
    }
    row.findings = [...new Set(row.findings)].sort();
  }
  const counts: Record<ImportStatus, number> = { valid: 0, incomplete: 0, invalid: 0, unsupported: 0, duplicate: 0, conflict: 0 };
  for (const row of records) counts[row.status]++;
  const sourceWarnings = [...new Set([...selection.warnings, ...(kind==="pionxzh" && sources.some(file=>file.recordCount===0)?["empty_export_file"]:[])])].sort();
  const manifest: OfflineManifest = {
    schemaVersion: 1, kind: kind==="official"?"chatarchive-official-snapshot":"chatarchive-pionxzh-snapshot", snapshotId,
    ...(usedOfficialColonRoot ? { projectionRules: OFFICIAL_COLON_ROOT_RULES } : {}),
    ...(kind==="pionxzh"?{acquisition:pionAcquisition}:{}),
    accountCompleteness: "unknown", assetCompleteness: "not_imported", accountArtifacts: "not_imported",
    scope: "supplied_conversation_files_only",
    conversationStatus: sourceWarnings.length || sources.some(file => file.status !== "parsed" || kind==="pionxzh" && file.recordCount===0) ||
      counts.incomplete || counts.invalid || counts.unsupported || counts.conflict ? "partial" : "source_reconciled",
    sourceFiles: sources, sourceWarnings, records, counts,
  };
  const text = prettyJson(manifest);
  if (Buffer.byteLength(text) > LIMITS.fileBytes) throw new Error("Manifest size limit exceeded");
  // A manifest must satisfy the same parser limits used by verification.
  strictJson(text);
  await emit("archive.json", Buffer.from(text));
  return manifest;
}

async function buildSnapshot(input: string, output: string, kind: SourceKind, allowOfficialColonRoot: boolean): Promise<OfflineManifest> {
  const sourceRoot = path.join(output, "source");
  const selection = await copySources(input, sourceRoot, LIMITS, kind);
  await mkdir(path.join(output, "records"), { mode: 0o700 });
  return reconstructSnapshot(selection, sourceRoot, kind, (relative, bytes) =>
    writeFile(path.join(output, relative), bytes, { flag: "wx", mode: 0o600 }), allowOfficialColonRoot);
}

/** Shared read-only preflight for explicit local imports and ingestion.
 * Absolute and relative paths are operator inputs, never archive record data. */
export async function validateImportPaths(input: string, output: string) {
  const inputInfo = await lstat(input);
  if (inputInfo.isSymbolicLink()) throw new Error("Source symbolic links are unsupported");
  if (!(inputInfo.isFile() || inputInfo.isDirectory())) throw new Error("Expected a regular import source");
  const source = await realpath(input);
  const absolute = path.resolve(output);
  const name = path.basename(absolute);
  if (!name) throw new Error("Invalid destination");
  const parent = await canonicalDirectory(path.dirname(absolute));
  const target = path.join(parent, name);
  const repo = await realpath(path.resolve(import.meta.dirname, "../.."));
  if (within(repo, source) || within(source, repo) || within(repo, target) || within(target, repo)) throw new Error("Keep source and output outside the repository");
  if (within(source, target) || within(target, source)) throw new Error("Source and destination overlap");
  return { source, target };
}

async function treeHashes(root: string): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  let total = 0;
  let entries = 0;
  async function walk(directory: string, relative: string, depth = 0) {
    if (depth > LIMITS.depth) throw new Error("Archive depth limit exceeded");
    for await (const entry of await opendir(directory)) {
      if (++entries > LIMITS.records + LIMITS.files + 3) throw new Error("Archive path limit exceeded");
      const name = relative + entry.name;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        if (relative || !["source", "records"].includes(entry.name)) throw new Error("Unexpected archive directory");
        result.set(name + "/", "directory");
        await walk(full, name + "/", depth + 1);
      } else if (entry.isFile() && !entry.isSymbolicLink()) {
        const info = await lstat(full);
        if (!info.isFile() || info.isSymbolicLink() || info.size > LIMITS.recordBytes * 8) throw new Error("Unsafe archive file");
        const hash = createHash("sha256");
        let bytes = 0;
        for await (const chunk of createReadStream(full)) {
          bytes += chunk.length; total += chunk.length;
          if (bytes > info.size || total > LIMITS.sourceBytes + LIMITS.projectionBytes + LIMITS.fileBytes) throw new Error("Archive verification limit exceeded");
          hash.update(chunk);
        }
        if (bytes !== info.size) throw new Error("Archive file changed during verification");
        result.set(name, hash.digest("hex"));
      } else throw new Error("Unsupported archive entry");
    }
  }
  await walk(root, "");
  return result;
}

function compareHashes(left: Map<string, string>, right: Map<string, string>) {
  if (left.size !== right.size || [...left].some(([name, hash]) => right.get(name) !== hash)) {
    throw new Error("Existing snapshot differs or is damaged; preserved without changes. Choose a new destination.");
  }
}

async function compareSnapshot(candidate: string, existing: string) {
  compareHashes(await treeHashes(candidate), await treeHashes(existing));
}

async function requireSnapshot(target: string) {
  const dir = await lstat(target);
  if (!dir.isDirectory() || dir.isSymbolicLink()) throw new Error("Existing destination is not a regular directory");
  const marker = path.join(target, "archive.json");
  const info = await lstat(marker);
  if (!info.isFile() || info.isSymbolicLink() || info.size > LIMITS.fileBytes) throw new Error("Invalid existing snapshot manifest");
  const value = strictJson(new TextDecoder("utf-8", { fatal: true }).decode(await readFile(marker)));
  if (!isJsonObject(value) || value.schemaVersion !== 1 || (value.kind !== "chatarchive-official-snapshot" && value.kind !== "chatarchive-pionxzh-snapshot"))
    throw new Error("Unsupported existing archive schema; preserved without changes");
  const kind: SourceKind = value.kind==="chatarchive-pionxzh-snapshot"?"pionxzh":"official";
  if (value.projectionRules !== undefined && (kind !== "official" || value.projectionRules !== OFFICIAL_COLON_ROOT_RULES))
    throw new Error("Unsupported existing archive projection rules; preserved without changes");
  return { kind, allowOfficialColonRoot: value.projectionRules === OFFICIAL_COLON_ROOT_RULES };
}

async function importSnapshot(input: string, output: string, kind:SourceKind): Promise<{ manifest: OfflineManifest; unchanged: boolean }> {
  const { source, target } = await validateImportPaths(input, output);
  try {
    await mkdir(target, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const existing = await requireSnapshot(target);
    if (existing.kind !== kind) throw new Error("Existing archive acquisition kind differs");
    const temp = await mkdtemp(path.join(path.dirname(target), ".chatarchive-verify-"));
    try {
      const manifest = await buildSnapshot(source, temp, kind, existing.allowOfficialColonRoot);
      await compareSnapshot(temp, target);
      return { manifest, unchanged: true };
    } finally { await rm(temp, { recursive: true, force: true }); }
  }
  return { manifest: await buildSnapshot(source, target, kind, kind === "official"), unchanged: false };
}

export const importOfficial = (input:string, output:string) => importSnapshot(input,output,"official");
export const importPionxzh = (input:string, output:string) => importSnapshot(input,output,"pionxzh");

export async function verifyOfficial(output: string): Promise<OfflineManifest> {
  const target = path.resolve(output);
  const realTarget = await realpath(target);
  const repo = await realpath(path.resolve(import.meta.dirname, "../.."));
  if (within(repo, realTarget) || within(realTarget, repo)) throw new Error("Keep archive outside the repository");
  const { kind, allowOfficialColonRoot } = await requireSnapshot(target);
  const source = path.join(realTarget, "source");
  const sourceInfo = await lstat(source);
  if (!sourceInfo.isDirectory() || sourceInfo.isSymbolicLink()) throw new Error("Invalid source directory");
  // Recompute the entire expected tree, not just a selected record or a
  // trusted manifest. No temporary source copies or projections are necessary.
  const selection = await scanSources(source, LIMITS, kind);
  const expected = new Map<string, string>([["source/", "directory"], ["records/", "directory"]]);
  for (const file of selection.files) expected.set("source/" + file.name, file.sha256);
  const manifest = await reconstructSnapshot(selection, source, kind, (relative, bytes) => {
    if (expected.has(relative)) throw new Error("Duplicate reconstructed archive path");
    expected.set(relative, digest(bytes));
  }, allowOfficialColonRoot);
  compareHashes(expected, await treeHashes(realTarget));
  return manifest;
}
