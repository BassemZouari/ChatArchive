import type { RawCompletionMarker } from "../core/capture-store";
import { hashJson, sha256Hex } from "../core/hash";
import { isJsonObject, stableStringify } from "../core/json";
import { prettyJson, toJsonValue } from "../core/serialization";
import type { InventoryConversation } from "../core/types";
import { graphFindings } from "./capture";
import { parseConversationDetail } from "./envelopes";

type ReadEvidence = (path: string) => Promise<string | undefined>;
const digest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const canonical = (value: unknown) => stableStringify(toJsonValue(value));
function sameSet(a: string[], b: string[]): boolean {
  const right = new Set(b);
  return a.length === b.length && new Set(a).size === a.length && right.size === b.length && a.every(v => right.has(v));
}

/** Reconcile a raw marker with immutable listing, detail and batch revisions. */
export async function validateRawConversationEvidence(read: ReadEvidence, base: string,
  row: InventoryConversation, marker: RawCompletionMarker, workspace: string): Promise<boolean> {
  try {
    if (marker.schemaVersion !== 1 || marker.provider !== "chatgpt-web" || marker.conversationId !== row.conversationId ||
        marker.logicalKey !== row.logicalKey || marker.workspaceFingerprint !== workspace ||
        !Array.isArray(row.listingRecords) || row.listingRecords.length === 0 ||
        !Array.isArray(row.listingHashes) || !Array.isArray(marker.listingHashes) ||
        !sameSet(row.listingHashes, marker.listingHashes) ||
        !["batch", "single", "shared"].includes(marker.retrievalSource)) return false;
    const listingHashes = new Set<string>();
    for (const listing of row.listingRecords) {
      if (!isJsonObject(listing) || (listing.id !== row.conversationId && !row.memberships.some(m =>
        m.scope === "shared" && m.shareId === listing.id &&
        (listing.conversation_id === row.conversationId || row.conversationId === "share_" + m.shareId)))) return false;
      listingHashes.add(await hashJson(listing));
      const text = prettyJson(listing);
      if (await read(base + "/source/listing-" + await sha256Hex(text) + ".json") !== text) return false;
    }
    if (!sameSet([...listingHashes], row.listingHashes) || !digest(marker.detailHash) ||
        marker.detailPath !== base + "/source/detail-" + marker.detailHash + ".json") return false;
    const detailText = await read(marker.detailPath);
    if (detailText === undefined || await sha256Hex(detailText) !== marker.detailHash) return false;
    const original: unknown = JSON.parse(detailText);
    const detail = parseConversationDetail(toJsonValue(original));
    const sharedAlias = marker.retrievalSource === "shared" && row.memberships.some(m =>
      m.scope === "shared" && typeof m.shareId === "string" && row.conversationId === "share_" + m.shareId);
    if ((!sharedAlias && (detail.id ?? detail.conversation_id) !== row.conversationId) || graphFindings(detail).length) return false;
    if (marker.batchHash === null && marker.batchPath === null) return marker.retrievalSource !== "batch";
    if (!digest(marker.batchHash) || marker.batchPath !== base + "/source/batch-" + marker.batchHash + ".json") return false;
    const batchText = await read(marker.batchPath);
    if (batchText === undefined || await sha256Hex(batchText) !== marker.batchHash) return false;
    const batch: unknown = JSON.parse(batchText);
    if (marker.retrievalSource !== "batch") return true;
    const candidates = Array.isArray(batch) ? batch : isJsonObject(batch) ?
      Array.isArray(batch.items) ? batch.items : Array.isArray(batch.conversations) ? batch.conversations : Object.values(batch) : [];
    const matching = candidates.filter(value => isJsonObject(value) && (value.id ?? value.conversation_id) === row.conversationId);
    return matching.length === 1 && canonical(matching[0]) === canonical(original);
  } catch { return false; }
}
