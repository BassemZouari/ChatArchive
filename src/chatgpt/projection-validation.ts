import { renderConversationMarkdown } from "../core/markdown";
import { isJsonObject, stableStringify } from "../core/json";
import { toJsonValue } from "../core/serialization";
import type { InventoryConversation, NormalizedConversation } from "../core/types";
import { discoverAssets } from "./assets";
import type { ChatGptConversationDetail } from "./envelopes";
import { normalizeConversation } from "./normalize";

export function linkNormalizedAssets(normalized: NormalizedConversation, assets: Array<{ providerId: string | null; relativePath: string | null; status: string }>): void {
  const unused = assets.filter((asset) => asset.relativePath && asset.status === "complete");
  for (const message of normalized.messages) {
    for (const part of message.parts) {
      if (part.kind !== "asset" || !part.assetId) continue;
      const providerId = part.assetId.replace(/^(?:sediment|file-service):\/\//, "");
      let index = unused.findIndex((asset) => asset.providerId === providerId);
      if (index < 0) index = unused.findIndex((asset) => asset.providerId === null);
      if (index >= 0) part.assetPath = unused.splice(index, 1)[0]!.relativePath!;
    }
  }
}

const canonical = (value: unknown) => stableStringify(toJsonValue(value));
const ordinal = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
function canonicalProjection(value: NormalizedConversation) {
  return canonical({ ...value, nodes: [...value.nodes].sort((a,b) => ordinal(a.id,b.id)),
    messages: [...value.messages].sort((a,b) => ordinal(a.nodeId,b.nodeId)),
    rootNodeIds: [...value.rootNodeIds].sort(ordinal),
    findings: [...value.findings].sort((a,b) => ordinal(canonical(a),canonical(b))) });
}

/** Reconstruct the normalized view and expected logical asset set from raw detail.
 * Physical bytes, listing provenance and marker hashes are checked by the caller.
 */
export function validateConversationProjection(
  detail: ChatGptConversationDetail, inventory: InventoryConversation, workspace: string,
  projected: unknown, assets: unknown, assetStatus: unknown,
): boolean {
  try {
    if (!isJsonObject(projected) || !isJsonObject(assets) || assets.schemaVersion !== 1 ||
        assets.conversationId !== inventory.conversationId || assets.status !== assetStatus ||
        !Array.isArray(assets.assets)) return false;
    if (assetStatus !== "complete" && assetStatus !== "partial" && assetStatus !== "not_requested") return false;
    const expectedAssets = new Map(discoverAssets(detail).map(asset => [asset.logicalId, asset]));
    const links: Array<{ providerId: string | null; relativePath: string | null; status: string }> = [];
    let failed = 0;
    if (assetStatus === "not_requested" && assets.assets.length !== 0) return false;
    for (const asset of assets.assets) {
      if (!isJsonObject(asset) || typeof asset.logicalId !== "string") return false;
      const expected = expectedAssets.get(asset.logicalId);
      if (!expected || asset.providerId !== expected.providerId || asset.sourceMessageId !== expected.sourceMessageId ||
          asset.kind !== expected.kind) return false;
      expectedAssets.delete(asset.logicalId);
      if (asset.status === "failed") {
        failed++;
        if (asset.relativePath !== null || asset.sha256 !== null) return false;
      } else if (asset.status !== "complete" || typeof asset.relativePath !== "string" ||
        typeof asset.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(asset.sha256) ||
        !/^assets\/[a-f0-9]{64}\.[a-z0-9]+$/.test(asset.relativePath.replace(/^\.\.\/\.\.\//, "")) ||
        !asset.relativePath.replace(/^\.\.\/\.\.\//, "").startsWith("assets/" + asset.sha256 + ".")) return false;
      links.push({providerId: expected.providerId, relativePath: typeof asset.relativePath === "string" ? asset.relativePath : null, status: asset.status});
    }
    if (assetStatus !== "not_requested" && (expectedAssets.size || (assetStatus === "partial") !== (failed > 0))) return false;
    const expected = normalizeConversation(detail, inventory, workspace);
    if (expected.findings.some(f => f.severity === "error")) return false;
    linkNormalizedAssets(expected, links);
    return canonicalProjection(projected as unknown as NormalizedConversation) === canonicalProjection(expected);
  } catch { return false; }
}

export function validateDerivedViews(row: InventoryConversation, normalized: NormalizedConversation, detailHash: string,
  version: string, metadata: string | undefined, markdown: string | undefined): boolean {
  try {
    return metadata !== undefined && canonical(JSON.parse(metadata)) === canonical({
      logicalKey: row.logicalKey, memberships: row.memberships, listingHashes: row.listingHashes,
      detailHash, normalizerVersion: version,
    }) && markdown === renderConversationMarkdown(normalized);
  } catch { return false; }
}
