import { isJsonObject, stableStringify } from "../core/json";
import { safePathSegment } from "../core/paths";
import { IncrementalSha256 } from "../core/sha256-stream";
import type { InventoryConversation, JsonObject } from "../core/types";


type Page = { record: JsonObject; body: JsonObject };
const digest = (value: string) => new IncrementalSha256().update(new TextEncoder().encode(value)).digestHex();
const jsonHash = (value: JsonObject) => digest(stableStringify(value));
const id = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(value);
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const cursor = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9._~-]{1,512}$/.test(value);
const membership = (scope: string, project = "", share = "") => JSON.stringify([scope, project, share]);

/** Validate recorded chains against already hash-checked page bodies. No provider access. */
export function reconcileInventoryChains(inventory: JsonObject, pages: Page[]): boolean {
  if (!Array.isArray(inventory.chains) || !inventory.chains.length || !Array.isArray(inventory.conversations)) return false;
  const byChain = new Map<string, Page[]>();
  const observed = new Map<string, Set<string>>();
  const listingHashes = new Map<string, Set<string>>();
  const projectHashes = new Map<string, string>();
  const projectIds = new Set<string>();
  const projectChains = new Set<string>();
  for (const page of pages) {
    if (typeof page.record.chainId !== "string") return false;
    const group = byChain.get(page.record.chainId) ?? [];
    group.push(page);
    byChain.set(page.record.chainId, group);
  }
  const chainIds = new Set<string>();
  for (const chain of inventory.chains) {
    if (!isJsonObject(chain) || typeof chain.chainId !== "string" || chainIds.has(chain.chainId) ||
        chain.complete !== true || !count(chain.pageCount) || !count(chain.itemCount) ||
        !count(chain.uniqueConversationCount)) return false;
    chainIds.add(chain.chainId);
    const scope = chain.scope;
    if (scope !== "main" && scope !== "archived" && scope !== "shared" && scope !== "project") return false;
    const projectIndex = scope === "project" && chain.chainId === "project-index";
    const project = scope === "project" && !projectIndex ? chain.projectId : "";
    if (scope === "project" && !projectIndex) {
      if (!id(project) || chain.chainId !== "project-" + project || projectChains.has(project)) return false;
      projectChains.add(project);
    } else if (chain.chainId !== (projectIndex ? "project-index" : scope)) return false;
    const entries = byChain.get(chain.chainId);
    if (!entries || !entries.length || entries.length !== chain.pageCount) return false;
    entries.sort((a,b) => Number(a.record.pageNumber) - Number(b.record.pageNumber));
    const seen = new Set<string>();
    const seenCursors = new Set<string>();
    let next: string | null = projectIndex ? null : scope === "project" ? "0" : null;
    let offset = 0;
    let total: number | null = null;
    let terminal: string | null = null;
    for (const [index, {record,body}] of entries.entries()) {
      if (terminal !== null || record.scope !== scope || record.pageNumber !== index+1 || !isJsonObject(record.request) ||
          !Array.isArray(body.items) || record.itemCount !== body.items.length || record.duplicateCount !== 0 ||
          (body.has_missing_conversations !== undefined && body.has_missing_conversations !== false)) return false;
      const ids: string[] = [];
      for (const item of body.items) {
        if (!isJsonObject(item)) return false;
        const first = projectIndex && isJsonObject(item.gizmo) ? item.gizmo : item;
        const inner = projectIndex && isJsonObject(first.gizmo) ? first.gizmo : first;
        if (!id(inner.id) || seen.has(inner.id)) return false;
        const rawId = inner.id;
        seen.add(rawId); ids.push(rawId);
        if (projectIndex) { projectIds.add(rawId); projectHashes.set(rawId, jsonHash(item)); }
        else {
          const logical = scope === "shared" ? (id(item.conversation_id) ? item.conversation_id : "share_" + rawId) : rawId;
          const keys = observed.get(logical) ?? new Set<string>();
          keys.add(membership(scope, typeof project === "string" ? project : "", scope === "shared" ? rawId : ""));
          observed.set(logical, keys);
          const hashes = listingHashes.get(logical) ?? new Set<string>();
          hashes.add(jsonHash(item));
          listingHashes.set(logical, hashes);
        }
      }
      if (record.orderedIdHash !== digest(ids.join("\n"))) return false;
      if (scope === "project") {
        if ((record.request.cursor ?? null) !== next || (!projectIndex && record.request.projectId !== project)) return false;
        const returned = body.cursor ?? null;
        if (returned !== null && (!cursor(returned) || returned === next || seenCursors.has(returned) || !ids.length)) return false;
        if (record.nextCursor !== returned) return false;
        if (returned === null) terminal = "cursor_exhausted";
        else seenCursors.add(returned);
        next = returned;
      } else {
        if (record.request.offset !== offset || !count(record.request.limit) || record.request.limit < 1 ||
            ids.length > record.request.limit || record.nextCursor !== null ||
            (body.offset !== undefined && body.offset !== offset) ||
            (body.limit !== undefined && (!count(body.limit) || body.limit < 1 || ids.length > body.limit))) return false;
        const declared = body.total ?? null;
        if (declared !== null) {
          if (!count(declared) || (total !== null && total !== declared)) return false;
          total = declared;
        }
        if (total !== null && offset + ids.length > total) return false;
        if (!ids.length) {
          if (total !== null && offset < total) return false;
          terminal = (scope === "shared" ? declared === 0 : total === 0) && offset === 0 ? "recognized_empty_account" : "empty_page";
        } else if (total !== null && offset + ids.length === total) terminal = "declared_total_reached";
      }
      if (record.terminationReason !== terminal) return false;
      offset += ids.length;
    }
    if (terminal === null || chain.terminationReason !== terminal || chain.itemCount !== offset ||
        chain.uniqueConversationCount !== (projectIndex ? 0 : seen.size)) return false;
  }
  if (!chainIds.has("main") || byChain.size !== chainIds.size || projectIds.size !== projectChains.size ||
      [...projectIds].some(project => !projectChains.has(project))) return false;
  const declaredProjects = inventory.projects ?? [];
  if (!Array.isArray(declaredProjects) || declaredProjects.length !== projectIds.size ||
      new Set(declaredProjects.map(p => isJsonObject(p) ? p.projectId : null)).size !== projectIds.size ||
      declaredProjects.some(p => !isJsonObject(p) || !id(p.projectId) || !projectIds.has(p.projectId) || p.rawHash !== projectHashes.get(p.projectId))) return false;
  if (observed.size !== inventory.conversations.length) return false;
  for (const row of inventory.conversations) {
    if (!isJsonObject(row) || !id(row.conversationId) || !Array.isArray(row.memberships)) return false;
    const hashes = listingHashes.get(row.conversationId);
    if (!hashes || !Array.isArray(row.listingHashes) || row.listingHashes.length !== hashes.size ||
        new Set(row.listingHashes).size !== hashes.size || row.listingHashes.some(h => typeof h !== "string" || !hashes.has(h)) ||
        !Array.isArray(row.listingRecords)) return false;
    const recordHashes = new Set<string>();
    for (const record of row.listingRecords) {
      if (!isJsonObject(record)) return false;
      recordHashes.add(jsonHash(record));
    }
    if (recordHashes.size !== hashes.size || [...recordHashes].some(h => !hashes.has(h))) return false;
    const keys = observed.get(row.conversationId);
    if (!keys || row.memberships.length !== keys.size) return false;
    const claimed = new Set<string>();
    for (const entry of row.memberships) {
      if (!isJsonObject(entry) || typeof entry.scope !== "string") return false;
      const key = membership(entry.scope, typeof entry.projectId === "string" ? entry.projectId : "", typeof entry.shareId === "string" ? entry.shareId : "");
      if (!keys.has(key) || claimed.has(key)) return false;
      claimed.add(key);
    }
  }
  return true;
}

/** Independently read and authenticate the supplied inventory page references.
 * Historical/unknown shapes are not promoted to reconciled status.
 */
export async function verifyInventoryEvidence(inventory: unknown, read: (path: string) => Promise<string | undefined>): Promise<boolean> {
  try {
    if (!isJsonObject(inventory) || inventory.schemaVersion !== 1 || inventory.provider !== "chatgpt-web" ||
        inventory.complete !== true || !Array.isArray(inventory.pages) || !inventory.pages.length) return false;
    const pages: Page[] = [];
    for (const record of inventory.pages) {
      if (!isJsonObject(record) || typeof record.scope !== "string" || typeof record.chainId !== "string" ||
          !count(record.pageNumber) || record.pageNumber < 1 ||
          typeof record.rawResponseHash !== "string" || !/^[a-f0-9]{64}$/.test(record.rawResponseHash)) return false;
      const name = "source/inventory/" + safePathSegment(record.scope) + "/" + safePathSegment(record.chainId, "chain", 220) +
        "/page-" + String(record.pageNumber).padStart(6, "0") + "-" + record.rawResponseHash + ".json";
      const text = await read(name);
      if (text === undefined) return false;
      const body: unknown = JSON.parse(text);
      if (!isJsonObject(body) || jsonHash(body) !== record.rawResponseHash) return false;
      pages.push({ record, body });
    }
    return reconcileInventoryChains(inventory, pages);
  } catch { return false; }
}

/** Historical retention is evidence-relative: only original current rows from
 * hash-checked snapshots with fully reconciled chains establish provenance. */
export async function verifiedHistoricalRows(workspace: string, paths: string[],
  read: (path: string) => Promise<string | undefined>): Promise<Set<string>> {
  const result = new Set<string>();
  for (const name of paths) {
    const match = /^source\/inventory\/snapshots\/inventory-([a-f0-9]{64})\.json$/.exec(name);
    if (!match) continue;
    try {
      const text = await read(name);
      if (text === undefined || digest(text) !== match[1]) continue;
      const snapshot: unknown = JSON.parse(text);
      if (!isJsonObject(snapshot) || snapshot.workspaceFingerprint !== workspace || !Array.isArray(snapshot.conversations) ||
          !await verifyInventoryEvidence(snapshot, read)) continue;
      for (const row of snapshot.conversations) {
        if (isJsonObject(row) && id(row.conversationId) && row.logicalKey === workspace + "/" + row.conversationId)
          result.add(jsonHash(row));
      }
    } catch { /* Missing or damaged snapshot is not provenance. */ }
  }
  return result;
}

export function hasHistoricalRow(row: InventoryConversation, history: Set<string>): boolean {
  return history.has(digest(stableStringify(JSON.parse(JSON.stringify(row)) as JsonObject)));
}
