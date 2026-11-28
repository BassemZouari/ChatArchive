import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { safeProjectId, validateAccountEvidence, validateProjectEvidence, type AuxiliaryEvidenceReader } from "../chatgpt/auxiliary-validation";
import { graphFindings } from "../chatgpt/capture";
import { parseConversationDetail } from "../chatgpt/envelopes";
import { NORMALIZER_VERSION } from "../chatgpt/normalize";
import { validateDerivedViews, validateConversationProjection } from "../chatgpt/projection-validation";
import { isJsonObject, stableStringify } from "../core/json";
import { conversationBasePath, legacyConversationBasePath, safePathSegment } from "../core/paths";
import { prettyJson, toJsonValue } from "../core/serialization";
import type { InventoryConversation, JsonObject } from "../core/types";
import { strictJson } from "./importer";
import { hasHistoricalRow, reconcileInventoryChains, verifiedHistoricalRows } from "../chatgpt/inventory-evidence";
import { LEGACY_LIMITS, checkOutsideRepo, copyEvidence, digest, externalDirectory, isDigest, ordinal, safeEvidenceName, scanEvidence, within, type EvidenceFile } from "./legacy-evidence";

interface MigrationRow {
  logicalKey: string | null;
  sourceBase: string | null;
  status: "validated" | "unresolved";
  findings: string[];
  projection?: { path: string; sha256: string };
}
interface Plan {
  schemaVersion: 1;
  kind: "chatarchive-legacy-migration";
  workspaceFingerprint: string;
  accountCompleteness: "unknown";
  conversationStatus: "source_reconciled" | "partial";
  auxiliaryStatus: "not_observed" | "unverified" | "validated";
  files: EvidenceFile[];
  records: MigrationRow[];
  findings: string[];
  planId: string;
}
const canonical = (value: unknown) => stableStringify(toJsonValue(value));
const jsonHash = (value: unknown) => digest(canonical(value));
const identifier = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(value);
function requireObject(value: unknown) {
  if (!isJsonObject(value)) throw new Error("Expected object evidence");
  return value;
}

class Evidence {
  readonly files: Map<string, EvidenceFile>;
  constructor(readonly root: string, files: EvidenceFile[], readonly stored = false) {
    this.files = new Map(files.map(file => [file.path, file]));
  }
  async text(name: string, hash?: string): Promise<string> {
    const file = this.files.get(name);
    if (!file || file.bytes > LEGACY_LIMITS.jsonBytes || (hash !== undefined && file.sha256 !== hash))
      throw new Error("Missing or inconsistent referenced evidence");
    const target = path.join(this.root, this.stored ? "evidence/" + file.sha256 : name);
    const info = await lstat(target);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== file.bytes) throw new Error("Changed evidence");
    const bytes = await readFile(target);
    if (digest(bytes) !== file.sha256) throw new Error("Changed evidence");
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }
  async object(name: string, hash?: string) {
    return requireObject(strictJson(await this.text(name, hash)));
  }
}

async function validateRecord(evidence: Evidence, row: InventoryConversation, base: string, workspace: string, pageRecords: Set<string>, retained: boolean) {
  const complete = await evidence.object(base + "/complete.json");
  const raw = await evidence.object(base + "/raw-complete.json", String(complete.rawMarkerHash));
  const identity = (marker: Record<string, unknown>) => marker.schemaVersion === 1 && marker.provider === "chatgpt-web" &&
    marker.logicalKey === row.logicalKey && marker.conversationId === row.conversationId && marker.workspaceFingerprint === workspace;
  if (!identity(complete) || !identity(raw)) throw new Error("identity_unverified");
  if (evidence.files.has(base + "/identity.json")) {
    const owner = await evidence.object(base + "/identity.json");
    if (owner.schemaVersion !== 1 || owner.logicalKey !== row.logicalKey || owner.conversationId !== row.conversationId || owner.workspaceFingerprint !== workspace)
      throw new Error("identity_unverified");
  }
  if (!Array.isArray(row.listingRecords) || !row.listingRecords.length || !Array.isArray(row.listingHashes) ||
      !row.listingHashes.every(isDigest) || canonical(row.listingHashes) !== canonical(raw.listingHashes) ||
      canonical(row.listingHashes) !== canonical(complete.listingHashes)) throw new Error("listing_unverified");
  const listingHashes = new Set<string>();
  for (const listing of row.listingRecords) {
    const hash = jsonHash(listing);
    if (!isJsonObject(listing) || (!retained && !pageRecords.has(hash))) throw new Error("listing_unverified");
    if (listing.id !== row.conversationId && !row.memberships.some(m =>
      m.scope === "shared" && m.shareId === listing.id &&
      (listing.conversation_id === row.conversationId || row.conversationId === "share_" + m.shareId)))
      throw new Error("listing_identity_unverified");
    const revision = base + "/source/listing-" + digest(prettyJson(listing)) + ".json";
    if (canonical(await evidence.object(revision)) !== canonical(listing)) throw new Error("listing_unverified");
    listingHashes.add(hash);
  }
  if (canonical([...listingHashes].sort()) !== canonical([...row.listingHashes].sort())) throw new Error("listing_unverified");
  if (!isDigest(raw.detailHash) || raw.detailHash !== complete.detailHash || raw.detailPath !== base + "/source/detail-" + raw.detailHash + ".json")
    throw new Error("raw_reference_invalid");
  const original = await evidence.object(raw.detailPath, raw.detailHash);
  const detail = parseConversationDetail(original);
  const sharedAlias = raw.retrievalSource === "shared" && row.memberships.some(m => m.scope === "shared" && typeof m.shareId === "string" && row.conversationId === "share_" + m.shareId);
  if ((!sharedAlias && (detail.id ?? detail.conversation_id) !== row.conversationId) || graphFindings(detail).length || detail.current_node === null)
    throw new Error("raw_graph_unverified");
  if (!["single", "batch", "shared"].includes(String(raw.retrievalSource))) throw new Error("raw_retrieval_unknown");
  if (raw.batchHash !== null || raw.batchPath !== null) {
    if (!isDigest(raw.batchHash) || raw.batchPath !== base + "/source/batch-" + raw.batchHash + ".json") throw new Error("batch_reference_invalid");
    const batch = strictJson(await evidence.text(raw.batchPath, raw.batchHash));
    if (raw.retrievalSource === "batch") {
      const candidates = Array.isArray(batch) ? batch : isJsonObject(batch) ?
        Array.isArray(batch.items) ? batch.items : Array.isArray(batch.conversations) ? batch.conversations : Object.values(batch) : [];
      const matching = candidates.filter(c => isJsonObject(c) && (c.id ?? c.conversation_id) === row.conversationId);
      if (matching.length !== 1 || canonical(matching[0]) !== canonical(original)) throw new Error("batch_identity_unverified");
    }
  } else if (raw.retrievalSource === "batch") throw new Error("batch_evidence_missing");

  const assets = await evidence.object(base + "/assets.json", String(complete.assetsHash));
  if (assets.schemaVersion !== 1 || assets.conversationId !== row.conversationId ||
      assets.status !== complete.assetStatus || !["complete", "not_requested"].includes(String(assets.status)) || !Array.isArray(assets.assets))
    throw new Error("asset_index_unverified");
  for (const value of assets.assets) {
    const asset = requireObject(value);
    if (asset.status === "not_requested" && assets.status === "not_requested") continue;
    if (asset.status !== "complete" || !isDigest(asset.sha256) || typeof asset.relativePath !== "string" ||
        typeof asset.byteSize !== "number" || asset.byteSize <= 0) throw new Error("asset_unverified");
    const name = asset.relativePath.replace(/^\.\.\/\.\.\//, "");
    const file = evidence.files.get(name);
    if (!/^assets\/[a-f0-9]{64}\.[a-z0-9]+$/.test(name) || !name.startsWith("assets/" + asset.sha256 + ".") ||
        !file || file.sha256 !== asset.sha256 || file.bytes !== asset.byteSize) throw new Error("asset_unverified");
  }
  const normalized = await evidence.object(base + "/conversation.json", String(complete.normalizedHash));
  if (complete.normalizerVersion !== NORMALIZER_VERSION ||
      !validateConversationProjection(detail, row, workspace, normalized, assets, complete.assetStatus))
    throw new Error("projection_unverified");
  const markdown = await evidence.text(base + "/conversation.md", String(complete.markdownHash));
  const metadata = await evidence.text(base + "/metadata.json", complete.metadataHash === undefined ? undefined : String(complete.metadataHash));
  if (!validateDerivedViews(row, normalized as unknown as import("../core/types").NormalizedConversation, String(raw.detailHash), NORMALIZER_VERSION, metadata, markdown))
    throw new Error("derived_views_unverified");
  return String(complete.normalizedHash);
}

async function buildPlan(evidence: Evidence): Promise<Plan> {
  const inventory = await evidence.object("inventory.json");
  if (inventory.schemaVersion !== 1 || inventory.provider !== "chatgpt-web" ||
      typeof inventory.workspaceFingerprint !== "string" || !/^[a-f0-9]{32}$/.test(inventory.workspaceFingerprint))
    throw new Error("Unsupported legacy inventory schema");
  const workspace = inventory.workspaceFingerprint;
  const findings = new Set<string>();
  if (inventory.complete !== true || !Array.isArray(inventory.chains) || !inventory.chains.length ||
      inventory.chains.some(chain => !isJsonObject(chain) || chain.complete !== true || typeof chain.terminationReason !== "string"))
    findings.add("inventory_not_terminal");
  if (evidence.files.has("archive.json")) {
    const archive = await evidence.object("archive.json");
    if (archive.schemaVersion !== 1 || archive.provider !== "chatgpt-web" || archive.workspaceFingerprint !== workspace)
      throw new Error("Legacy manifest identity mismatch");
  }
  const checkedPages: { record: JsonObject; body: JsonObject }[] = [];
  const pageRecords = new Set<string>();
  const pageIds = new Set<string>();
  if (!Array.isArray(inventory.pages) || !inventory.pages.length) findings.add("inventory_pages_unverified");
  else for (const entry of inventory.pages) {
    try {
      const page = requireObject(entry);
      if (!isDigest(page.rawResponseHash) || typeof page.scope !== "string" || typeof page.chainId !== "string" ||
          !Number.isSafeInteger(page.pageNumber) || Number(page.pageNumber) < 1 || page.duplicateCount !== 0)
        throw new Error("page");
      const name = "source/inventory/" + safePathSegment(page.scope) + "/" + safePathSegment(page.chainId, "chain", 220) +
        "/page-" + String(page.pageNumber).padStart(6, "0") + "-" + page.rawResponseHash + ".json";
      const body = await evidence.object(name);
      if (jsonHash(body) !== page.rawResponseHash || !Array.isArray(body.items) || body.items.length !== page.itemCount ||
          (body.has_missing_conversations !== undefined && body.has_missing_conversations !== false))
        throw new Error("page");
      checkedPages.push({ record: page, body });
      if (page.chainId !== "project-index") for (const item of body.items) {
        if (!isJsonObject(item) || !identifier(item.id)) throw new Error("page_identity");
        const id = page.scope === "shared" ? (identifier(item.conversation_id) ? item.conversation_id : "share_" + item.id) : item.id;
        pageRecords.add(jsonHash(item));
        pageIds.add(id);
      }
    } catch { findings.add("inventory_pages_unverified"); }
  }

  if (!Array.isArray(inventory.conversations) ||
      (inventory.absentConversations !== undefined && !Array.isArray(inventory.absentConversations)))
    throw new Error("Unsupported legacy inventory records");
  if (!reconcileInventoryChains(inventory, checkedPages)) findings.add("inventory_chain_unverified");
  const entries = [...inventory.conversations.map(value => ({ value, retained: false })),
    ...(Array.isArray(inventory.absentConversations) ? inventory.absentConversations.map(value => ({ value, retained: true })) : [])];
  const currentHashes = new Set<string>();
  const currentIds = new Set<string>();
  for (const value of inventory.conversations) {
    if (!isJsonObject(value) || !identifier(value.conversationId) || !Array.isArray(value.listingHashes) || !value.listingHashes.every(isDigest)) {
      findings.add("inventory_listing_set_mismatch");
      continue;
    }
    currentIds.add(value.conversationId);
    for (const hash of value.listingHashes) currentHashes.add(hash);
  }
  if (canonical([...currentHashes].sort()) !== canonical([...pageRecords].sort()) ||
      canonical([...currentIds].sort()) !== canonical([...pageIds].sort())) findings.add("inventory_listing_set_mismatch");
  const bases = new Set([...evidence.files.keys()].filter(name => /^conversations\/[^/]+\//.test(name)).map(name => name.split("/").slice(0, 2).join("/")));
  const groups = new Map<string, string[]>();
  for (const base of bases) groups.set(base.toLowerCase(), [...(groups.get(base.toLowerCase()) ?? []), base]);
  const idCounts = new Map<string, number>();
  for (const { value } of entries) if (isJsonObject(value) && typeof value.conversationId === "string") idCounts.set(value.conversationId, (idCounts.get(value.conversationId) ?? 0) + 1);
  const historical = await verifiedHistoricalRows(workspace, [...evidence.files.keys()], name => evidence.files.has(name) ? evidence.text(name) : Promise.resolve(undefined));
  const records: MigrationRow[] = [];
  const visited = new Set<string>();
  const projections = new Set<string>();
  for (const { value, retained } of entries) {
    const row: MigrationRow = { logicalKey: null, sourceBase: null, status: "unresolved", findings: [] };
    records.push(row);
    if (!isJsonObject(value) || !identifier(value.conversationId) || value.logicalKey !== workspace + "/" + value.conversationId ||
        !Array.isArray(value.memberships) || !value.memberships.every(m => isJsonObject(m) && typeof m.scope === "string") ||
        idCounts.get(value.conversationId) !== 1) { row.findings.push("inventory_identity_unverified"); continue; }
    row.logicalKey = value.logicalKey;
    const id = value.conversationId;
    const possible = new Set([...(groups.get(legacyConversationBasePath(id).toLowerCase()) ?? []),
      ...(groups.get(conversationBasePath(id).toLowerCase()) ?? [])]);
    const matching: string[] = [];
    for (const base of possible) {
      try {
        const marker = await evidence.object(base + "/complete.json");
        if (marker.conversationId === id && marker.logicalKey === row.logicalKey && marker.workspaceFingerprint === workspace) matching.push(base);
      } catch { /* no verified owner */ }
    }
    if (matching.length !== 1 || visited.has(matching[0]!)) { row.findings.push("source_owner_unverified"); continue; }
    const base = matching[0]!;
    visited.add(base);
    row.sourceBase = base;
    try {
      if (!retained && [...findings].some(f => f.startsWith("inventory_"))) throw new Error("inventory_chain_unverified");
      if (retained && !hasHistoricalRow(value as unknown as InventoryConversation, historical)) throw new Error("retained_provenance_unverified");
      const hash = await validateRecord(evidence, value as unknown as InventoryConversation, base, workspace, pageRecords, retained);
      const relative = "records/id-" + digest(row.logicalKey) + ".json";
      if (projections.has(relative)) throw new Error("canonical_identity_collision");
      projections.add(relative);
      row.projection = { path: relative, sha256: hash };
      row.status = "validated";
    } catch { row.findings.push("record_evidence_unverified"); }
  }
  for (const base of [...bases].sort(ordinal)) if (!visited.has(base)) records.push({ logicalKey: null, sourceBase: base, status: "unresolved", findings: ["unassigned_evidence"] });
  // Retained records lack a direct current-page claim; the migration does not claim current membership.
  // Validated retained rows are historical only, never current membership.
  const auxiliaryReader: AuxiliaryEvidenceReader = {
    text: name => evidence.files.has(name) ? evidence.text(name) : Promise.resolve(undefined),
    matches: async (name, hash, bytes) => {
      const file = evidence.files.get(name);
      return !!file && file.sha256 === hash && (bytes === undefined || file.bytes === bytes);
    },
  };
  const hasAccount = [...evidence.files.keys()].some(name => name.startsWith("source/account/"));
  const hasProject = [...evidence.files.keys()].some(name => name.startsWith("projects/")) ||
    (Array.isArray(inventory.projects) && inventory.projects.length > 0);
  const projects = Array.isArray(inventory.projects) ? inventory.projects : [];
  let auxiliaryValid = !hasAccount || await validateAccountEvidence(auxiliaryReader, workspace);
  const projectBases = new Set<string>();
  for (const project of projects) {
    if (!isJsonObject(project) || !safeProjectId(project.projectId) ||
        projectBases.has(project.projectId.toLowerCase()) || !await validateProjectEvidence(auxiliaryReader, project)) {
      auxiliaryValid = false;
      continue;
    }
    projectBases.add(project.projectId.toLowerCase());
    const rawHashes = checkedPages.filter(p => p.record.chainId === "project-index").flatMap(p => Array.isArray(p.body.items) ? p.body.items.map(jsonHash) : []);
    if (!rawHashes.includes(String(project.rawHash))) auxiliaryValid = false;
  }
  if ([...evidence.files.keys()].some(name => name.startsWith("projects/") && !projectBases.has(name.split("/")[1]!.toLowerCase()))) auxiliaryValid = false;
  const auxiliaryStatus: Plan["auxiliaryStatus"] = hasAccount || hasProject ? (auxiliaryValid ? "validated" : "unverified") : "not_observed";
  if (auxiliaryStatus === "unverified") findings.add("auxiliary_scope_preserved_not_validated");
  if ([...evidence.files.keys()].some(name => name.startsWith("staging/") || name.endsWith(".part"))) findings.add("interrupted_source_evidence");
  const base = {
    schemaVersion: 1 as const, kind: "chatarchive-legacy-migration" as const, workspaceFingerprint: workspace,
    accountCompleteness: "unknown" as const, auxiliaryStatus,
    conversationStatus: findings.size || records.some(row => row.status !== "validated") ? "partial" as const : "source_reconciled" as const,
    files: [...evidence.files.values()].sort((a, b) => ordinal(a.path, b.path)),
    records: records.sort((a, b) => ordinal(a.logicalKey ?? "", b.logicalKey ?? "") || ordinal(a.sourceBase ?? "", b.sourceBase ?? "")),
    findings: [...findings].sort(),
  };
  const result = { ...base, planId: jsonHash(base) };
  const text = prettyJson(result);
  if (Buffer.byteLength(text) > LEGACY_LIMITS.jsonBytes) throw new Error("Migration plan size limit exceeded");
  strictJson(text);
  return result;
}

export async function inspectLegacy(input: string): Promise<Plan> {
  const root = await externalDirectory(input);
  return buildPlan(new Evidence(root, await scanEvidence(root)));
}
export async function migrateLegacy(input: string, output: string, planId: string): Promise<Plan> {
  const source = await externalDirectory(input);
  const target = path.resolve(await realpath(path.dirname(path.resolve(output))), path.basename(path.resolve(output)));
  await checkOutsideRepo(target);
  if (within(source, target) || within(target, source)) throw new Error("Source and destination overlap");
  const plan = await inspectLegacy(source);
  if (plan.planId !== planId) throw new Error("Source differs from approved migration plan");
  await mkdir(target, { mode: 0o700 });
  await mkdir(path.join(target, "evidence"), { mode: 0o700 });
  await mkdir(path.join(target, "records"), { mode: 0o700 });
  const copied = new Set<string>();
  for (const file of plan.files) {
    if (copied.has(file.sha256)) continue;
    await copyEvidence(path.join(source, file.path), file, path.join(target, "evidence", file.sha256));
    copied.add(file.sha256);
  }
  const bySourcePath = new Map(plan.files.map(file => [file.path, file]));
  for (const row of plan.records) if (row.projection && row.sourceBase) {
    const file = bySourcePath.get(row.sourceBase + "/conversation.json")!;
    await copyEvidence(path.join(target, "evidence", file.sha256), file, path.join(target, row.projection.path));
  }
  if ((await inspectLegacy(source)).planId !== planId) throw new Error("Source changed during migration");
  const reconstructed = await buildPlan(new Evidence(target, plan.files, true));
  if (canonical(reconstructed) !== canonical(plan)) throw new Error("Migrated evidence does not reconcile");
  await writeFile(path.join(target, "migration.json"), prettyJson(plan), { flag: "wx", mode: 0o600 });
  return verifyLegacy(target);
}
export async function verifyLegacy(output: string): Promise<Plan> {
  const root = await externalDirectory(output);
  const actual = await scanEvidence(root, 2 * LEGACY_LIMITS.bytes + LEGACY_LIMITS.jsonBytes, 2 * LEGACY_LIMITS.entries + 3);
  const byPath = new Map(actual.map(file => [file.path, file]));
  const manifest = new Evidence(root, actual);
  const plan = await manifest.object("migration.json");
  if (plan.schemaVersion !== 1 || plan.kind !== "chatarchive-legacy-migration" || !Array.isArray(plan.files)) throw new Error("Unsupported migration manifest");
  const files: EvidenceFile[] = [];
  const names = new Set<string>();
  const expected = new Set(["migration.json"]);
  let total = 0;
  for (const entry of plan.files) {
    if (!isJsonObject(entry) || typeof entry.path !== "string" || !safeEvidenceName(entry.path) || names.has(entry.path) ||
        !isDigest(entry.sha256) || typeof entry.bytes !== "number" || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0)
      throw new Error("Invalid evidence manifest");
    names.add(entry.path);
    total += entry.bytes;
    if (names.size > LEGACY_LIMITS.entries || total > LEGACY_LIMITS.bytes) throw new Error("Migration evidence limit exceeded");
    const name = "evidence/" + entry.sha256;
    const stored = byPath.get(name);
    if (!stored || stored.sha256 !== entry.sha256 || stored.bytes !== entry.bytes) throw new Error("Missing or damaged evidence");
    files.push({ path: entry.path, sha256: entry.sha256, bytes: entry.bytes });
    expected.add(name);
  }
  const reconstructed = await buildPlan(new Evidence(root, files, true));
  if (canonical(reconstructed) !== canonical(plan)) throw new Error("Migration plan does not reconcile");
  for (const row of reconstructed.records) if (row.projection) {
    if (byPath.get(row.projection.path)?.sha256 !== row.projection.sha256) throw new Error("Damaged migrated projection");
    expected.add(row.projection.path);
  }
  if (actual.length !== expected.size || actual.some(file => !expected.has(file.path))) throw new Error("Unexpected migration files");
  return reconstructed;
}
