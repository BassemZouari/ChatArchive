import { validateRawConversationEvidence } from "./raw-evidence";
import { preserveAndWrite } from "../core/recovery";
import { hasHistoricalRow, verifiedHistoricalRows, verifyInventoryEvidence } from "./inventory-evidence";
import { validateDerivedViews, validateConversationProjection } from "./projection-validation";
import type { ConversationCompletionMarker } from "./capture-engine";
import { safeProjectId, validateAccountEvidence, validateProjectEvidence, type AuxiliaryEvidenceReader } from "./auxiliary-validation";
import { NORMALIZER_VERSION } from "./normalize";
import { graphFindings } from "./capture";
import { parseConversationDetail } from "./envelopes";
import type { RawCompletionMarker } from "../core/capture-store";
import type { ArchiveFileSystem } from "../core/filesystem";
import { sha256Hex } from "../core/hash";
import { conversationBasePath } from "../core/paths";
import { IncrementalSha256 } from "../core/sha256-stream";
import { parseJson, prettyJson } from "../core/serialization";
import type {
  ArchiveManifest,
  AssetRecord,
  ConversationAssetIndex,
  ConversationInventory,
  InventoryConversation,
  NormalizedConversation,
  ProjectAssetIndex,
} from "../core/types";

export interface ArchiveAuditFinding {
  severity: "warning" | "error";
  code: string;
  message: string;
  path?: string;
}

export interface ArchiveAuditReport {
  schemaVersion: 1;
  provider: "chatgpt-web";
  workspaceFingerprint: string;
  auditedAt: string;
  terminalState: "complete" | "conversations_complete_assets_partial" | "incomplete";
  expectedConversationCount: number;
  completeConversationCount: number;
  extraRetainedConversationCount: number;
  projectCount: number;
  logicalAssetReferenceCount: number;
  physicalAssetCount: number;
  partialAssetReferenceCount: number;
  archiveBytes: number;
  assetBytes: number;
  inventorySetHash: string;
  completionSetHash: string;
  normalizedSetHash: string;
  conversationsIndexHash: string;
  assetsIndexHash: string;
  findings: ArchiveAuditFinding[];
}

export async function auditArchive(options: {
  filesystem: ArchiveFileSystem;
  extensionVersion: string;
  now?: () => Date;
}): Promise<ArchiveAuditReport> {
  const { filesystem } = options;
  const inventory = parseJson<ConversationInventory>(await filesystem.readText("inventory.json"));
  if (!inventory || inventory.schemaVersion !== 1 || inventory.provider !== "chatgpt-web" || !inventory.complete) {
    throw new Error("A complete ChatGPT inventory is required for archive audit.");
  }
  if (!Array.isArray(inventory.conversations) || !Array.isArray(inventory.chains) ||
      inventory.conversations.some(row => !row || typeof row.conversationId !== "string" ||
        row.logicalKey !== inventory.workspaceFingerprint + "/" + row.conversationId) ||
      new Set(inventory.conversations.map(row => row.conversationId)).size !== inventory.conversations.length)
    throw new Error("Invalid or conflicting archive inventory identities.");
  const findings: ArchiveAuditFinding[] = [];
  const inventoryVerified = await verifyInventoryEvidence(inventory, path => filesystem.readText(path));
  if (!inventoryVerified) findings.push(error("INVENTORY_EVIDENCE_UNVERIFIED", "Current inventory page evidence is incomplete or inconsistent."));
  const allPaths = await filesystem.listPaths();
  const historical = await verifiedHistoricalRows(inventory.workspaceFingerprint, allPaths, path => filesystem.readText(path));
  const completionPaths = allPaths.filter((path) => /^conversations\/[^/]+\/complete\.json$/.test(path));
  const expectedIds = inventory.conversations.map((item) => item.conversationId).sort();
  const expectedPaths = new Set(inventory.conversations.map(item => conversationBasePath(item.conversationId) + "/complete.json"));
  const completionIds: string[] = [];
  const normalizedIds: string[] = [];
  const assetRows: Array<Record<string, unknown>> = [];
  const conversationRows: Array<Record<string, unknown>> = [];
  let validatedRetainedCount = 0;
  let partialAssetReferenceCount = 0;
  let logicalAssetReferenceCount = 0;

  for (const conversation of inventory.conversations) {
    const findingStart = findings.length;
    const base = conversationBasePath(conversation.conversationId);
    const markerPath = `${base}/complete.json`;
    const marker = parseJson<ConversationCompletionMarker>(await filesystem.readText(markerPath));
    if (!marker) {
      findings.push(error("CONVERSATION_COMPLETION_MISSING", "Expected conversation has no readable completion marker.", markerPath));
      continue;
    }
    const rawMarkerPath = `${base}/raw-complete.json`;
    const normalizedPath = `${base}/conversation.json`;
    const markdownPath = `${base}/conversation.md`;
    const assetsPath = `${base}/assets.json`;
    const rawMarkerText = await filesystem.readText(rawMarkerPath);
    const normalizedText = await filesystem.readText(normalizedPath);
    const markdownText = await filesystem.readText(markdownPath);
    const assetsText = await filesystem.readText(assetsPath);
    const identitiesMatch = marker.schemaVersion === 1
      && marker.provider === "chatgpt-web"
      && marker.logicalKey === conversation.logicalKey
      && marker.conversationId === conversation.conversationId
      && marker.workspaceFingerprint === inventory.workspaceFingerprint;
    if (!identitiesMatch) findings.push(error("CONVERSATION_COMPLETION_IDENTITY", "Completion marker identity does not match inventory.", markerPath));
    await verifyTextHash(rawMarkerText, marker.rawMarkerHash, rawMarkerPath, findings);
    await verifyTextHash(normalizedText, marker.normalizedHash, normalizedPath, findings);
    await verifyTextHash(markdownText, marker.markdownHash, markdownPath, findings);
    await verifyTextHash(assetsText, marker.assetsHash, assetsPath, findings);
    await verifyMetadata(filesystem, base, marker, findings);

    const rawMarker = parseJson<RawCompletionMarker>(rawMarkerText);
    const normalized = parseJson<NormalizedConversation>(normalizedText);
    if (!rawMarker || !isNormalizedConversation(normalized)) {
      findings.push(error("CONVERSATION_DERIVED_INVALID", "Raw completion or normalized conversation JSON is invalid.", base));
    } else {
      await verifyRawGraph(filesystem, base, marker, rawMarker, normalized, findings, conversation);
      if (inventoryVerified && !findings.slice(findingStart).some(isConversationError)) {
        completionIds.push(conversation.conversationId);
        normalizedIds.push(conversation.conversationId);
        conversationRows.push({
          logicalKey: conversation.logicalKey,
          conversationId: conversation.conversationId,
          title: normalized.title,
          createTime: normalized.createTime,
          updateTime: normalized.updateTime,
          memberships: normalized.memberships,
          normalizedPath,
          rawPath: rawMarker.detailPath,
          normalizedHash: marker.normalizedHash,
          assetStatus: marker.assetStatus,
        });
      }
    }
    const assets = parseJson<ConversationAssetIndex>(assetsText);
    if (!assets || !Array.isArray(assets.assets)) findings.push(error("ASSET_INDEX_INVALID", "Conversation asset index is invalid.", assetsPath));
    else {
      logicalAssetReferenceCount += assets.assets.length;
      partialAssetReferenceCount += assets.assets.filter((asset) => asset?.status === "failed").length;
      const verified = await verifyAssets(filesystem, assets.assets, findings);
      if (completionIds.includes(conversation.conversationId)) {
        for (const asset of verified) assetRows.push({ ...asset, logicalKey: conversation.logicalKey, conversationId: conversation.conversationId });
      }
    }
  }

  const auxiliaryReader: AuxiliaryEvidenceReader = {
    text: path => filesystem.readText(path),
    matches: async (path, digest, bytes) => {
      const actual = await hashAndSize(filesystem, path).catch(() => null);
      return !!actual && actual.sha256 === digest && (bytes === undefined || actual.byteSize === bytes);
    },
  };
  if (allPaths.some(path => path.startsWith("source/account/")) &&
      !await validateAccountEvidence(auxiliaryReader, inventory.workspaceFingerprint))
    findings.push(error("ACCOUNT_EVIDENCE_UNVERIFIED", "Account artifact evidence is incomplete or inconsistent."));
  for (const project of inventory.projects ?? []) {
    const projectVerified = await validateProjectEvidence(auxiliaryReader, project);
    if (!projectVerified)
      findings.push(error("PROJECT_ASSET_EVIDENCE_UNVERIFIED", "Project evidence is incomplete or inconsistent."));
    if (!project || !safeProjectId(project.projectId)) continue;
    const path = `projects/${project.projectId}/assets.json`;
    const index = parseJson<ProjectAssetIndex>(await filesystem.readText(path));
    if (!index || !Array.isArray(index.assets)) {
      findings.push(error("PROJECT_ASSET_INDEX_MISSING", "Inventoried project has no readable asset index.", path));
      continue;
    }
    logicalAssetReferenceCount += index.assets.length;
    partialAssetReferenceCount += index.assets.filter((asset) => asset?.status === "failed").length;
    const verified = await verifyAssets(filesystem, index.assets, findings);
    if (inventoryVerified && projectVerified) for (const asset of verified)
      assetRows.push({ ...asset, logicalKey: inventory.workspaceFingerprint + "/project/" + project.projectId, projectId: project.projectId });
  }

  const retainedIds = new Set<string>();
  for (const path of completionPaths) {
    if (!expectedPaths.has(path)) {
      const findingStart = findings.length;
      const marker = parseJson<ConversationCompletionMarker>(await filesystem.readText(path));
      if (!marker?.conversationId) {
        findings.push(error("RETAINED_COMPLETION_INVALID", "Retained completion marker is not readable.", path));
        continue;
      }
      const base = path.replace(/\/complete\.json$/, "");
      if (marker.schemaVersion !== 1 || marker.provider !== "chatgpt-web" ||
          marker.workspaceFingerprint !== inventory.workspaceFingerprint || marker.logicalKey !== inventory.workspaceFingerprint + "/" + marker.conversationId ||
          !/^[A-Za-z0-9_-]{1,256}$/.test(marker.conversationId) || conversationBasePath(marker.conversationId) !== base ||
          expectedIds.includes(marker.conversationId) || retainedIds.has(marker.conversationId)) {
        findings.push(error("RETAINED_COMPLETION_INVALID", "Retained conversation identity is outside the archive scope.", path));
        continue;
      }
      retainedIds.add(marker.conversationId);
      const normalizedPath = `${base}/conversation.json`;
      const rawMarkerPath = `${base}/raw-complete.json`;
      const normalizedText = await filesystem.readText(normalizedPath);
      const rawMarkerText = await filesystem.readText(rawMarkerPath);
      const assetsText = await filesystem.readText(`${base}/assets.json`);
      await verifyTextHash(rawMarkerText, marker.rawMarkerHash, rawMarkerPath, findings);
      await verifyTextHash(normalizedText, marker.normalizedHash, normalizedPath, findings);
      await verifyTextHash(assetsText, marker.assetsHash, `${base}/assets.json`, findings);
      await verifyTextHash(await filesystem.readText(base + "/conversation.md"), marker.markdownHash, base + "/conversation.md", findings);
      await verifyMetadata(filesystem, base, marker, findings);
      const normalized = parseJson<NormalizedConversation>(normalizedText);
      const rawMarker = parseJson<RawCompletionMarker>(rawMarkerText);
      if (!isNormalizedConversation(normalized) || !rawMarker) {
        findings.push(error("RETAINED_CONVERSATION_INVALID", "Retained conversation raw or normalized record is invalid.", base));
        continue;
      }
      const retained = inventory.absentConversations?.find(row => row.logicalKey === marker.logicalKey);
      if (!retained || !hasHistoricalRow(retained, historical))
        findings.push(error("RETAINED_PROVENANCE_UNVERIFIED", "Retained conversation lacks verified historical inventory evidence.", base));
      await verifyRawGraph(filesystem, base, marker, rawMarker, normalized, findings, retained);
      const retainedVerified = !findings.slice(findingStart).some(isConversationError);
      if (retainedVerified) {
        validatedRetainedCount++;
        conversationRows.push({
          logicalKey: marker.logicalKey,
          conversationId: marker.conversationId,
          title: normalized.title,
          createTime: normalized.createTime,
          updateTime: normalized.updateTime,
          memberships: normalized.memberships,
          normalizedPath,
          rawPath: rawMarker.detailPath,
          normalizedHash: marker.normalizedHash,
          assetStatus: marker.assetStatus,
          absentFromCurrentInventory: true,
        });
      }
      const assets = parseJson<ConversationAssetIndex>(assetsText);
      if (assets && Array.isArray(assets.assets)) {
        logicalAssetReferenceCount += assets.assets.length;
        partialAssetReferenceCount += assets.assets.filter((asset) => asset?.status === "failed").length;
        const verified = await verifyAssets(filesystem, assets.assets, findings);
        if (retainedVerified) for (const asset of verified)
          assetRows.push({ ...asset, logicalKey: marker.logicalKey, conversationId: marker.conversationId });
      }
    }
  }
  for (const path of allPaths.filter((candidate) => candidate.startsWith("staging/") || candidate.endsWith(".part"))) {
    findings.push(error("TEMPORARY_FILE_REMAINS", "A temporary or partial file remains in the archive.", path));
  }

  conversationRows.sort((left, right) => String(left.logicalKey).localeCompare(String(right.logicalKey)));
  const conversationsIndexText = jsonl(conversationRows);
  await preserveAndWrite(filesystem, "indexes/conversations.jsonl", conversationsIndexText);
  assetRows.sort((a,b) => (String(a.logicalKey) + "\0" + String(a.logicalId)).localeCompare(String(b.logicalKey) + "\0" + String(b.logicalId)));
  const assetsIndexText = jsonl(assetRows);
  await preserveAndWrite(filesystem, "indexes/assets.jsonl", assetsIndexText);
  const measuredPaths = await filesystem.listPaths();
  const physicalAssetPaths = measuredPaths.filter((path) => path.startsWith("assets/"));
  let archiveBytes = 0;
  let assetBytes = 0;
  for (const path of measuredPaths) {
    const size = await byteSize(filesystem, path);
    archiveBytes += size;
    if (path.startsWith("assets/")) assetBytes += size;
  }
  const expectedSet = unique(expectedIds);
  const completionSet = unique(completionIds.filter((id) => expectedIds.includes(id)));
  const normalizedSet = unique(normalizedIds);
  if (!sameSet(expectedSet, completionSet)) findings.push(error("COMPLETION_SET_MISMATCH", "Inventory and completion-marker sets differ."));
  if (!sameSet(expectedSet, normalizedSet)) findings.push(error("NORMALIZED_SET_MISMATCH", "Inventory and normalized-conversation sets differ."));

  const conversationErrors = findings.filter(isConversationError);
  const terminalState = conversationErrors.length > 0
    ? "incomplete" as const
    : partialAssetReferenceCount > 0 || findings.some((finding) => finding.severity === "error")
      ? "conversations_complete_assets_partial" as const
      : "complete" as const;
  const report: ArchiveAuditReport = {
    schemaVersion: 1,
    provider: "chatgpt-web",
    workspaceFingerprint: inventory.workspaceFingerprint,
    auditedAt: (options.now ?? (() => new Date()))().toISOString(),
    terminalState,
    expectedConversationCount: expectedSet.length,
    completeConversationCount: completionSet.length,
    extraRetainedConversationCount: validatedRetainedCount,
    projectCount: inventory.projects?.length ?? 0,
    logicalAssetReferenceCount,
    physicalAssetCount: physicalAssetPaths.length,
    partialAssetReferenceCount,
    archiveBytes,
    assetBytes,
    inventorySetHash: await setHash(expectedSet),
    completionSetHash: await setHash(completionSet),
    normalizedSetHash: await setHash(normalizedSet),
    conversationsIndexHash: await sha256Hex(conversationsIndexText),
    assetsIndexHash: await sha256Hex(assetsIndexText),
    findings,
  };
  await filesystem.writeTextAtomic("reports/validation.json", prettyJson(report));
  await filesystem.writeTextAtomic("reports/validation.md", renderValidation(report));
  const previousManifest = parseJson<ArchiveManifest>(await filesystem.readText("archive.json"));
  const manifest: ArchiveManifest = {
    schemaVersion: 1,
    provider: "chatgpt-web",
    workspaceFingerprint: inventory.workspaceFingerprint,
    selectedScopes: unique(inventory.chains.map((chain) => chain.scope)),
    extensionVersion: options.extensionVersion,
    normalizerVersion: conversationRows.length ? String((parseJson<NormalizedConversation>(await filesystem.readText(String(conversationRows[0]!.normalizedPath)))?.normalizerVersion) ?? "unknown") : "unknown",
    createdAt: previousManifest?.createdAt ?? report.auditedAt,
    updatedAt: report.auditedAt,
    runIds: unique((await filesystem.listPaths("runs")).map((path) => path.split("/").at(-1)?.replace(/\.json$/, "") ?? "").filter(Boolean)),
    currentIndexHashes: {
      conversations: report.conversationsIndexHash,
      assets: report.assetsIndexHash,
      inventorySet: report.inventorySetHash,
      completionSet: report.completionSetHash,
    },
  };
  await filesystem.writeTextAtomic("archive.json", prettyJson(manifest));
  return report;
}

async function verifyRawGraph(
  filesystem: ArchiveFileSystem,
  base: string,
  marker: ConversationCompletionMarker,
  rawMarker: RawCompletionMarker,
  normalized: NormalizedConversation,
  findings: ArchiveAuditFinding[],
  inventoryRow: InventoryConversation | undefined,
): Promise<void> {
  if (rawMarker.schemaVersion !== 1 || rawMarker.provider !== "chatgpt-web"
    || rawMarker.conversationId !== marker.conversationId || rawMarker.logicalKey !== marker.logicalKey
    || rawMarker.workspaceFingerprint !== marker.workspaceFingerprint || rawMarker.detailHash !== marker.detailHash
    || normalized.conversationId !== marker.conversationId || normalized.logicalKey !== marker.logicalKey
    || normalized.workspaceFingerprint !== marker.workspaceFingerprint
    || !/^[a-f0-9]{64}$/.test(rawMarker.detailHash)
    || rawMarker.detailPath !== base + "/source/detail-" + rawMarker.detailHash + ".json") {
    findings.push(error("RAW_GRAPH_IDENTITY_INVALID", "Referenced identity or path is inconsistent.", base));
    return;
  }
  if (rawMarker.batchHash !== null || rawMarker.batchPath !== null) {
    if (typeof rawMarker.batchHash !== "string" || !/^[a-f0-9]{64}$/.test(rawMarker.batchHash)
      || rawMarker.batchPath !== base + "/source/batch-" + rawMarker.batchHash + ".json") {
      findings.push(error("RAW_BATCH_REFERENCE_INVALID", "Batch reference is invalid.", base));
    } else {
      const bytes = await filesystem.readBytes(rawMarker.batchPath);
      if (bytes === undefined || await sha256Hex(bytes) !== rawMarker.batchHash) findings.push(error("RAW_BATCH_HASH_MISMATCH", "Referenced batch evidence is missing or damaged.", rawMarker.batchPath));
    }
  }
  const rawBytes = await filesystem.readBytes(rawMarker.detailPath);
  if (rawBytes === undefined || await sha256Hex(rawBytes) !== rawMarker.detailHash) {
    findings.push(error("RAW_DETAIL_HASH_MISMATCH", "Raw conversation detail is missing or does not match its marker.", rawMarker.detailPath));
    return;
  }
  let raw: ReturnType<typeof parseConversationDetail>;
  try {
    raw = parseConversationDetail(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBytes)));
  } catch {
    findings.push(error("RAW_GRAPH_INVALID", "Raw detail has no valid graph.", rawMarker.detailPath));
    return;
  }
  const sharedAlias = rawMarker.retrievalSource === "shared" && normalized.memberships.some(m => m?.scope === "shared" && typeof m.shareId === "string" && marker.conversationId === "share_" + m.shareId);
  if (!sharedAlias && (raw.id ?? raw.conversation_id) !== marker.conversationId) findings.push(error("RAW_GRAPH_IDENTITY_INVALID", "Raw identity differs from completion identity.", base));
  if (graphFindings(raw).length) findings.push(error("RAW_GRAPH_INVALID", "Raw graph invariants are not satisfied.", rawMarker.detailPath));
  if (normalized.currentNodeId !== raw.current_node || normalized.nodes.some((node) => {
    if (!node || typeof node.id !== "string") return true;
    const original = raw.mapping[node.id];
    return !original || node.parentId !== original.parent || node.messageId !== (original.message?.id ?? null)
      || !Array.isArray(node.childIds) || !sameSet([...node.childIds].sort(), [...original.children].sort());
  })) findings.push(error("GRAPH_RELATIONSHIP_MISMATCH", "Raw and normalized graph relationships differ.", rawMarker.detailPath));
  const rawNodeIds = Object.keys(raw.mapping).sort();
  const normalizedNodeIds = normalized.nodes.map((node) => node?.id ?? "").sort();
  if (!sameSet(rawNodeIds, normalizedNodeIds)) findings.push(error("GRAPH_NODE_SET_MISMATCH", "Raw and normalized graph-node sets differ.", rawMarker.detailPath));
  const selected = new Set<string>();
  let nodeId = raw.current_node;
  while (nodeId !== null && raw.mapping[nodeId] && !selected.has(nodeId)) {
    selected.add(nodeId);
    nodeId = raw.mapping[nodeId]!.parent;
  }
  if (normalized.messages.some(message => {
    if (!message || typeof message.nodeId !== "string") return true;
    const node = raw.mapping[message.nodeId];
    return !node?.message || node.message.id !== message.id
      || node.parent !== message.parentId || !Array.isArray(message.childIds)
      || !sameSet([...node.children].sort(), [...message.childIds].sort())
      || message.selected !== selected.has(message.nodeId)
      || message.createTime !== (node.message.create_time ?? null)
      || message.updateTime !== (node.message.update_time ?? null);
  })) findings.push(error("GRAPH_MESSAGE_RELATIONSHIP_MISMATCH", "Raw and normalized message relationships or timestamps differ.", rawMarker.detailPath));
  const rawMessageIds = Object.values(raw.mapping).flatMap((node) => typeof node?.message?.id === "string" ? [node.message.id] : []).sort();
  const normalizedMessageIds = normalized.messages.map((message) => message?.id ?? "").sort();
  if (!sameSet(rawMessageIds, normalizedMessageIds)) findings.push(error("GRAPH_MESSAGE_SET_MISMATCH", "Raw and normalized message sets differ.", rawMarker.detailPath));
  if (!inventoryRow || !await validateRawConversationEvidence(path => filesystem.readText(path), base, inventoryRow, rawMarker, marker.workspaceFingerprint))
    findings.push(error("RAW_PROVENANCE_UNVERIFIED", "Raw conversation listing or batch evidence does not reconcile.", base));
  if (!inventoryRow || !validateConversationProjection(raw, inventoryRow, marker.workspaceFingerprint,
      normalized, parseJson(await filesystem.readText(base + "/assets.json")), marker.assetStatus))
    findings.push(error("PROJECTION_UNVERIFIED", "Normalized projection cannot be reconciled with source evidence.", base));
  if (marker.normalizerVersion !== NORMALIZER_VERSION || !inventoryRow || !validateDerivedViews(inventoryRow, normalized, rawMarker.detailHash, marker.normalizerVersion,
      await filesystem.readText(base + "/metadata.json"), await filesystem.readText(base + "/conversation.md")))
    findings.push(error("DERIVED_VIEW_UNVERIFIED", "Metadata or Markdown disagrees with source projection.", base));
}

async function verifyMetadata(filesystem: ArchiveFileSystem, base: string, marker: ConversationCompletionMarker, findings: ArchiveAuditFinding[]): Promise<void> {
  if (typeof marker.metadataHash !== "string") {
    findings.push(error("METADATA_UNVERIFIED", "Legacy metadata has no verified digest; rebuild or explicitly migrate.", base));
    return;
  }
  const path = base + "/metadata.json";
  const bytes = await filesystem.readBytes(path);
  if (bytes === undefined || await sha256Hex(bytes) !== marker.metadataHash) findings.push(error("DERIVED_HASH_MISMATCH", "Required archive metadata is missing or damaged.", path));
}

async function verifyAssets(filesystem: ArchiveFileSystem, assets: AssetRecord[], findings: ArchiveAuditFinding[]): Promise<AssetRecord[]> {
  const verified: AssetRecord[] = [];
  for (const asset of assets) {
    if (!asset || typeof asset !== "object") {
      findings.push(error("ASSET_RECORD_INVALID", "Malformed asset record."));
      continue;
    }
    if (asset.status === "failed") continue;
    if (asset.status === "not_requested") continue;
    if (asset.status !== "complete" || typeof asset.relativePath !== "string" || typeof asset.sha256 !== "string" || !Number.isSafeInteger(asset.byteSize) || Number(asset.byteSize) <= 0) {
      findings.push(error("ASSET_RECORD_INCOMPLETE", "Completed asset record lacks a path, hash, or byte size."));
      continue;
    }
    const path = asset.relativePath.replace(/^\.\.\/\.\.\//, "");
    if (!/^assets\/[a-f0-9]{64}\.[a-z0-9]+$/.test(path) || !path.startsWith("assets/" + asset.sha256 + ".")) {
      findings.push(error("ASSET_PATH_INVALID", "Asset path does not resolve inside the archive asset store."));
      continue;
    }
    const actual = await hashAndSize(filesystem, path).catch(() => null);
    if (!actual || actual.sha256 !== asset.sha256 || actual.byteSize !== asset.byteSize) {
      findings.push(error("ASSET_HASH_MISMATCH", "Asset bytes do not match the logical reference.", path));
    } else if (actual.byteSize === 0) {
      findings.push(error("ASSET_ZERO_BYTES", "Downloaded asset is empty.", path));
    } else verified.push(asset);
  }
  return verified;
}

async function verifyTextHash(value: string | undefined, expected: string, path: string, findings: ArchiveAuditFinding[]): Promise<void> {
  if (value === undefined || await sha256Hex(value) !== expected) findings.push(error("DERIVED_HASH_MISMATCH", "Required archive text is missing or has the wrong hash.", path));
}

async function hashAndSize(filesystem: ArchiveFileSystem, path: string): Promise<{ sha256: string; byteSize: number }> {
  const hash = new IncrementalSha256();
  let byteSize = 0;
  for await (const chunk of filesystem.readByteChunks(path)) {
    hash.update(chunk);
    byteSize += chunk.byteLength;
  }
  return { sha256: hash.digestHex(), byteSize };
}

async function byteSize(filesystem: ArchiveFileSystem, path: string): Promise<number> {
  let size = 0;
  for await (const chunk of filesystem.readByteChunks(path)) size += chunk.byteLength;
  return size;
}

function isConversationError(finding: ArchiveAuditFinding): boolean {
  return finding.severity === "error" && !finding.code.startsWith("ASSET_") && !finding.code.startsWith("PROJECT_ASSET_");
}

function error(code: string, message: string, path?: string): ArchiveAuditFinding {
  return { severity: "error", code, message, ...(path === undefined ? {} : { path }) };
}

function isNormalizedConversation(value: NormalizedConversation | undefined): value is NormalizedConversation {
  return value?.schemaVersion === 1
    && value.provider === "chatgpt-web"
    && Array.isArray(value.nodes)
    && Array.isArray(value.messages)
    && Array.isArray(value.memberships);
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)].sort((left, right) => String(left).localeCompare(String(right)));
}

function sameSet(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function setHash(values: string[]): Promise<string> {
  return sha256Hex(values.join("\n"));
}

function jsonl(rows: Array<Record<string, unknown>>): string {
  return rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length ? "\n" : "");
}

function renderValidation(report: ArchiveAuditReport): string {
  const lines = [
    "# ChatGPTExporter validation",
    "",
    `Terminal state: **${report.terminalState}**`,
    "",
    `- Expected conversations: ${report.expectedConversationCount}`,
    `- Complete conversations: ${report.completeConversationCount}`,
    `- Retained conversations absent from current inventory: ${report.extraRetainedConversationCount}`,
    `- Projects: ${report.projectCount}`,
    `- Logical asset references: ${report.logicalAssetReferenceCount}`,
    `- Partial asset references: ${report.partialAssetReferenceCount}`,
    `- Physical assets: ${report.physicalAssetCount}`,
    `- Archive bytes audited: ${report.archiveBytes}`,
    `- Asset bytes audited: ${report.assetBytes}`,
    "",
    "## Set hashes",
    "",
    `- Inventory: \`${report.inventorySetHash}\``,
    `- Completion markers: \`${report.completionSetHash}\``,
    `- Normalized conversations: \`${report.normalizedSetHash}\``,
    "",
    "## Findings",
    "",
    ...(report.findings.length ? report.findings.map((finding) => `- ${finding.severity.toUpperCase()} ${finding.code}: ${finding.message}${finding.path ? ` (\`${finding.path}\`)` : ""}`) : ["- None."]),
    "",
  ];
  return lines.join("\n");
}
