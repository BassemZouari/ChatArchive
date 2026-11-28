/**
 * Local-evidence compatibility candidate. Inspired by the page-reconciliation
 * tests in ChatGPTExporter-Community commit 986c292 (MIT).
 * No transport, network, browser, credentials, archive writes or graph synthesis.
 */
import { findNodeAtLocation, parseTree, type Node } from "jsonc-parser";
import { parseMessage, type ChatGptMessage } from "../chatgpt/envelopes";
import { parseSourceTimestamp } from "../chatgpt/timestamp";
import { sha256Hex, utf8ByteLength } from "../core/hash";
import { isJsonObject, stableStringify } from "../core/json";
import { toJsonValue } from "../core/serialization";
import { strictJson } from "../core/strict-json";

type Scope = { workspaceFingerprint: string; conversationId: string };
export type PageObservation = Scope & { before: string | null; bodyText: string };
type Limits = { maxPages: number; maxBytes: number };
const DEFAULT_LIMITS: Limits = { maxPages: 1000, maxBytes: 64 * 1024 * 1024 };
const MAX_MESSAGES = 100_000;
const validId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(value);
const validCursor = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9._~+/:=-]{1,4096}$/.test(value);
const validHash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const own = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);
function fail(code: string): never { throw new Error("ORDERED_HISTORY_" + code); }

type Timestamp = { originalJson: string | null; unixSeconds: number | null };
type SourceMessage = { pageSha256: string; pageOrdinal: number; messageOrdinal: number; messageSha256: string };
type OrderedMessage = {
  id: string;
  message: ChatGptMessage;
  created: Timestamp;
  updated: Timestamp;
  observations: SourceMessage[];
};
type PageRecord = {
  sha256: string; byteLength: number; before: string | null;
  hasPrevious: boolean; hasNext: boolean; startCursor: string | null;
  identityBinding: "explicit" | "request_context_only";
  messageCount: number; overlapCount: number;
};
export interface OrderedHistoryCandidate extends Scope {
  schemaVersion: 1;
  kind: "chatarchive-ordered-history-candidate";
  coverage: {
    representation: "reconstructed_ordered_history";
    pages: "cursor_exhausted";
    branches: "unknown";
    account: "unknown";
    relationships: "not_supplied";
  };
  created: Timestamp;
  updated: Timestamp;
  pages: PageRecord[];
  messages: OrderedMessage[];
}

function checkLimits(limits: Limits, length: number) {
  if (!Number.isSafeInteger(limits.maxPages) || limits.maxPages < 1 || limits.maxPages > DEFAULT_LIMITS.maxPages ||
      !Number.isSafeInteger(limits.maxBytes) || limits.maxBytes < 1 || limits.maxBytes > DEFAULT_LIMITS.maxBytes ||
      length < 1 || length > limits.maxPages) fail("LIMIT");
}
function originalToken(text: string, tree: Node, location: (string | number)[]): string | null {
  const node = findNodeAtLocation(tree, location);
  return node ? text.slice(node.offset,node.offset+node.length) : null;
}
function timestamp(text: string, tree: Node, location: (string | number)[], value: unknown): Timestamp {
  try { return { originalJson: originalToken(text,tree,location), unixSeconds: parseSourceTimestamp(value) }; }
  catch { return fail("TIMESTAMP"); }
}

/** Rebuild the ordered view from supplied local JSON texts, newest page first.
 * Cursor exhaustion is source-relative, not proof of all provider history.
 * Exact raw message equality at overlapping boundaries is deliberately conservative.
 */
export async function reconcileOrderedHistory(scope: Scope, input: readonly PageObservation[],
  limits: Limits = DEFAULT_LIMITS): Promise<OrderedHistoryCandidate> {
  if (!validId(scope.conversationId) || !/^[a-f0-9]{32}$/.test(scope.workspaceFingerprint)) fail("SCOPE");
  checkLimits(limits,input.length);
  const pages: PageRecord[] = [];
  const cursors = new Set<string>();
  const messages = new Map<string, OrderedMessage>();
  let ordered: string[] = [];
  let expectedBefore: string | null = null;
  let totalBytes = 0;
  let created: Timestamp = {originalJson:null,unixSeconds:null};
  let updated: Timestamp = {originalJson:null,unixSeconds:null};
  for (const [pageOrdinal,observation] of input.entries()) {
    if (observation.workspaceFingerprint !== scope.workspaceFingerprint || observation.conversationId !== scope.conversationId ||
        observation.before !== expectedBefore || (pageOrdinal > 0 && expectedBefore === null)) fail("CONTEXT");
    if (typeof observation.bodyText !== "string" || !observation.bodyText.isWellFormed()) fail("PAGE");
    const text = observation.bodyText;
    const byteLength = utf8ByteLength(text);
    totalBytes += byteLength;
    if (totalBytes > limits.maxBytes) fail("LIMIT");
    let value: unknown;
    try { value = strictJson(text); } catch { fail("JSON"); }
    const tree = parseTree(text);
    if (!tree || !isJsonObject(value) || !Array.isArray(value.messages) || !value.messages.length ||
        !isJsonObject(value.page_info)) fail("PAGE");
    if (value.messages.length > MAX_MESSAGES) fail("LIMIT");
    const identities: unknown[] = [];
    for (const key of ["id","conversation_id"]) {
      if (own(value,key)) identities.push(value[key]);
      if (isJsonObject(value.conversation) && own(value.conversation,key)) identities.push(value.conversation[key]);
    }
    if ((pageOrdinal === 0 && !identities.length) || identities.some(v => v !== scope.conversationId)) fail("IDENTITY");
    const info = value.page_info;
    if (typeof info.has_previous_page !== "boolean" || typeof info.has_next_page !== "boolean" ||
        info.has_next_page !== (pageOrdinal > 0)) fail("FLAGS");
    const start = info.start_cursor;
    if (start !== null && start !== undefined && !validCursor(start)) fail("CURSOR");
    const startCursor = typeof start === "string" ? start : null;
    if (info.has_previous_page && (!startCursor || cursors.has(startCursor))) fail("CURSOR");
    if (pageOrdinal === 0) {
      created = timestamp(text,tree,["create_time"],value.create_time);
      updated = timestamp(text,tree,["update_time"],value.update_time);
    }
    const hash = await sha256Hex(text);
    const ids = new Set<string>();
    const rows: OrderedMessage[] = [];
    for (const [messageOrdinal,raw] of value.messages.entries()) {
      if (!isJsonObject(raw) || !validId(raw.id) || ids.has(raw.id)) fail("MESSAGE_ID");
      ids.add(raw.id);
      const location = ["messages",messageOrdinal];
      const exact = originalToken(text,tree,location);
      if (exact === null) fail("MESSAGE");
      let parsed: ChatGptMessage;
      try { parsed = parseMessage(raw,raw.id); } catch { fail("MESSAGE"); }
      rows.push({id:raw.id,message:parsed,
        created:timestamp(text,tree,[...location,"create_time"],raw.create_time),
        updated:timestamp(text,tree,[...location,"update_time"],raw.update_time),
        observations:[{pageSha256:hash,pageOrdinal,messageOrdinal,messageSha256:await sha256Hex(exact)}]});
    }
    let overlapCount = 0;
    // Find the length via the first existing identity, then validate the entire boundary.
    const firstExisting = rows.findIndex(row => messages.has(row.id));
    if (firstExisting >= 0) {
      overlapCount = rows.length-firstExisting;
      if (firstExisting === 0 || overlapCount > ordered.length) fail("PROGRESS");
      for (let i=0;i<overlapCount;i++) {
        const row=rows[firstExisting+i]!;
        if (row.id !== ordered[i]) fail("OVERLAP");
        const prior=messages.get(row.id)!;
        if (prior.observations[0]!.messageSha256 !== row.observations[0]!.messageSha256) fail("CONFLICT");
        prior.observations.push(row.observations[0]!);
      }
    }
    const additions = rows.slice(0,rows.length-overlapCount);
    if (!additions.length || additions.some(row=>messages.has(row.id)) || messages.size+additions.length > MAX_MESSAGES) fail("PROGRESS");
    for (const row of additions) messages.set(row.id,row);
    ordered = [...additions.map(row=>row.id),...ordered];
    pages.push({sha256:hash,byteLength,before:observation.before,hasPrevious:info.has_previous_page,hasNext:info.has_next_page,
      startCursor,identityBinding:identities.length?"explicit":"request_context_only",messageCount:rows.length,overlapCount});
    expectedBefore = info.has_previous_page ? startCursor : null;
    if (expectedBefore !== null) cursors.add(expectedBefore);
  }
  if (expectedBefore !== null) fail("INCOMPLETE");
  return { workspaceFingerprint:scope.workspaceFingerprint,conversationId:scope.conversationId,schemaVersion:1,kind:"chatarchive-ordered-history-candidate",
    coverage:{representation:"reconstructed_ordered_history",pages:"cursor_exhausted",branches:"unknown",account:"unknown",relationships:"not_supplied"},
    created,updated,pages,messages:ordered.map(id=>messages.get(id)!) };
}

/** The verifier takes an externally selected scope and content-addressed local
 * evidence reader, not arbitrary paths. It does not trust the derived history.
 */
export async function verifyOrderedHistoryEvidence(scope: Scope, claim: unknown,
  read: (sha256: string)=>Promise<string | undefined>, limits: Limits = DEFAULT_LIMITS): Promise<boolean> {
  try {
    if (!isJsonObject(claim) || claim.kind !== "chatarchive-ordered-history-candidate" ||
        claim.schemaVersion !== 1 || !Array.isArray(claim.pages)) return false;
    checkLimits(limits,claim.pages.length);
    const observations: PageObservation[] = [];
    let totalBytes=0;
    for (const page of claim.pages) {
      if (!isJsonObject(page) || !validHash(page.sha256) || !(page.before === null || validCursor(page.before))) return false;
      const bodyText=await read(page.sha256);
      if (typeof bodyText !== "string" || !bodyText.isWellFormed()) return false;
      totalBytes+=utf8ByteLength(bodyText);
      if (totalBytes>limits.maxBytes || await sha256Hex(bodyText)!==page.sha256) return false;
      observations.push({...scope,before:page.before,bodyText});
    }
    const rebuilt=await reconcileOrderedHistory(scope,observations,limits);
    return stableStringify(toJsonValue(rebuilt)) === stableStringify(toJsonValue(claim));
  } catch { return false; }
}
