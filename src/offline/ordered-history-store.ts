import type { ArchiveFileSystem } from "../core/filesystem";
import { sha256Hex, utf8ByteLength } from "../core/hash";
import { isJsonObject } from "../core/json";
import { prettyJson } from "../core/serialization";
import { verifyInventoryEvidence } from "../chatgpt/inventory-evidence";
import { auditArchive } from "../chatgpt/audit";
import { reconcileOrderedHistory, verifyOrderedHistoryEvidence, type OrderedHistoryCandidate, type PageObservation } from "./ordered-history";

export type OrderedEvidenceReader = Pick<ArchiveFileSystem, "readByteChunks" | "readText" | "listPaths">;
type Scope = Pick<PageObservation, "workspaceFingerprint" | "conversationId">;
const HASH = /^[a-f0-9]{64}$/;
const PAGE_LIMIT = 64 * 1024 * 1024;
const VIEW_LIMIT = 256 * 1024 * 1024;
const decoder = new TextDecoder("utf-8", {fatal:true,ignoreBOM:true});

function fail(code: string): never { throw new Error("ORDERED_STORE_" + code); }
function validateScope(scope: Scope) {
  if (!/^[a-f0-9]{32}$/.test(scope.workspaceFingerprint) || !/^[A-Za-z0-9_-]{1,256}$/.test(scope.conversationId)) fail("SCOPE");
}
async function base(scope: Scope): Promise<string> {
  validateScope(scope);
  return "ordered-histories/" + scope.workspaceFingerprint + "/id-" + await sha256Hex(scope.conversationId);
}
function file(root: string, kind: "attempts"|"pages"|"revisions", hash: string): string {
  if (!HASH.test(hash)) fail("HASH");
  return root + "/" + kind + "/" + hash + ".json";
}
async function read(fs: OrderedEvidenceReader, name: string, max: number): Promise<string | undefined> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for await (const chunk of fs.readByteChunks(name)) {
      length += chunk.byteLength;
      if (length > max) fail("LIMIT");
      chunks.push(chunk);
    }
  } catch (error) {
    if (length===0 && error instanceof DOMException && error.name==="NotFoundError") return undefined;
    throw error;
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk,offset); offset+=chunk.byteLength; }
  return decoder.decode(bytes);
}
async function put(fs: ArchiveFileSystem, name: string, text: string, max: number) {
  if (utf8ByteLength(text)>max) fail("LIMIT");
  const prior = await read(fs,name,max);
  if (prior === text) return;
  // Directory backend can leave a zero-byte newly created handle after interruption.
  // Empty files cannot be valid evidence in this namespace. Never replace nonempty data.
  if (prior !== undefined && prior !== "") fail("EXISTING_EVIDENCE");
  await fs.writeTextAtomic(name,text);
  if (await read(fs,name,max)!==text) fail("WRITE");
}
function descriptor(claim: OrderedHistoryCandidate, revision: string, inventoryHash:string) {
  return prettyJson({schemaVersion:1,kind:"ordered-history-local-attempt",
    workspaceFingerprint:claim.workspaceFingerprint,conversationId:claim.conversationId,revision,inventoryHash,
    pages:claim.pages.map(p=>({sha256:p.sha256,before:p.before}))});
}
type AttemptPage = {sha256:string;before:string|null};
type Attempt = {inventoryHash:string;pages:AttemptPage[]};
function inventoryPath(hash:string) {
  if(!HASH.test(hash)) fail("HASH");
  return "source/inventory/snapshots/inventory-"+hash+".json";
}
async function readAttempt(fs:OrderedEvidenceReader,scope:Scope,root:string,revision:string):Promise<Attempt|null> {
  const text=await read(fs,file(root,"attempts",revision),PAGE_LIMIT);
  if (!text) return null;
  const value:unknown=JSON.parse(text);
  if (!isJsonObject(value) || value.schemaVersion!==1 || value.kind!=="ordered-history-local-attempt" ||
      value.workspaceFingerprint!==scope.workspaceFingerprint || value.conversationId!==scope.conversationId ||
      value.revision!==revision || typeof value.inventoryHash!=="string" || !HASH.test(value.inventoryHash) || !Array.isArray(value.pages) || !value.pages.length || value.pages.length>1000 ||
      prettyJson(value)!==text) fail("ATTEMPT");
  const result:AttemptPage[]=[];
  for (const page of value.pages) {
    if (!isJsonObject(page) || typeof page.sha256!=="string" || !HASH.test(page.sha256) ||
        !(page.before===null || typeof page.before==="string" && /^[A-Za-z0-9._~+/:=-]{1,4096}$/.test(page.before))) fail("ATTEMPT");
    result.push({sha256:page.sha256,before:page.before});
  }
  const inventoryText=await read(fs,inventoryPath(value.inventoryHash),PAGE_LIMIT);
  if (!inventoryText || await sha256Hex(inventoryText)!==value.inventoryHash ||
      !(await inventoryIds(fs,scope.workspaceFingerprint,inventoryText)).has(scope.conversationId)) fail("INVENTORY_BINDING");
  return {inventoryHash:value.inventoryHash,pages:result};
}

async function inventoryIds(fs:OrderedEvidenceReader,workspace:string,text:string|undefined) {
  const value:unknown=text===undefined?null:JSON.parse(text);
  if (!isJsonObject(value) || value.workspaceFingerprint!==workspace ||
      !Array.isArray(value.conversations) || !await verifyInventoryEvidence(value,p=>fs.readText(p))) fail("INVENTORY");
  const ids=new Set<string>();
  for (const row of value.conversations) {
    if (!isJsonObject(row) || typeof row.conversationId!=="string" ||
        !/^[A-Za-z0-9_-]{1,256}$/.test(row.conversationId) ||
        row.logicalKey!==workspace+"/"+row.conversationId || ids.has(row.conversationId)) fail("INVENTORY");
    ids.add(row.conversationId);
  }
  return ids;
}
async function currentInventory(fs:ArchiveFileSystem,workspace:string) {
  const text=await read(fs,"inventory.json",PAGE_LIMIT);
  const ids=await inventoryIds(fs,workspace,text);
  return {ids,text:text!};
}

/** Single trusted writer; caller supplies local observations only.
 * The immutable revision file is the last write, not a graph completion marker.
 */
export async function commitOrderedHistory(fs: ArchiveFileSystem, scope: Scope, observations: readonly PageObservation[]) {
  const root=await base(scope);
  const claim=await reconcileOrderedHistory(scope,observations);
  const inventory=await currentInventory(fs,scope.workspaceFingerprint);
  if (!inventory.ids.has(scope.conversationId)) fail("NOT_INVENTORIED");
  const text=prettyJson(claim);
  if (utf8ByteLength(text)>VIEW_LIMIT) fail("LIMIT");
  const revision=await sha256Hex(text);
  const revisionPath=file(root,"revisions",revision);
  const prior=await read(fs,revisionPath,VIEW_LIMIT);
  if (prior!==undefined && prior!=="") {
    if (prior!==text || !await verifyOrderedRevision(fs,scope,revision)) fail("EXISTING_EVIDENCE");
    return {revision,unchanged:true};
  }
  const existing=await readAttempt(fs,scope,root,revision);
  const inventoryHash=existing?.inventoryHash??await sha256Hex(inventory.text);
  if (!existing) await put(fs,inventoryPath(inventoryHash),inventory.text,PAGE_LIMIT);
  await put(fs,file(root,"attempts",revision),descriptor(claim,revision,inventoryHash),PAGE_LIMIT);
  for (const [i,page] of claim.pages.entries()) {
    const body=observations[i]!.bodyText;
    if (await sha256Hex(body)!==page.sha256) fail("OBSERVATION_CHANGED");
    await put(fs,file(root,"pages",page.sha256),body,PAGE_LIMIT);
  }
  if (!await verifyOrderedHistoryEvidence(scope,claim,hash=>read(fs,file(root,"pages",hash),PAGE_LIMIT))) fail("RECONCILIATION");
  await put(fs,revisionPath,text,VIEW_LIMIT);
  return {revision,unchanged:false};
}

/** Resume a fully staged attempt without obtaining any new input. Missing
 * pages require the caller to supply the identical original observations.
 */
export async function resumeOrderedHistory(fs:ArchiveFileSystem,scope:Scope,revision:string) {
  const root=await base(scope);
  const attempt=await readAttempt(fs,scope,root,revision);
  if (!attempt) fail("ATTEMPT_MISSING");
  const observations:PageObservation[]=[];
  let total=0;
  for(const page of attempt.pages) {
    const bodyText=await read(fs,file(root,"pages",page.sha256),PAGE_LIMIT);
    if(!bodyText) fail("PENDING_SOURCE");
    if(await sha256Hex(bodyText)!==page.sha256) fail("SOURCE_HASH");
    total+=utf8ByteLength(bodyText);
    if(total>PAGE_LIMIT) fail("LIMIT");
    observations.push({...scope,before:page.before,bodyText});
  }
  const claim=await reconcileOrderedHistory(scope,observations);
  if(await sha256Hex(prettyJson(claim))!==revision) fail("ATTEMPT_REVISION");
  return commitOrderedHistory(fs,scope,observations);
}

/** Read-only, independently rebuilds every committed claim from retained source text. */
export async function verifyOrderedRevision(fs: OrderedEvidenceReader, scope: Scope, revision: string): Promise<OrderedHistoryCandidate | null> {
  try {
    const root=await base(scope);
    const text=await read(fs,file(root,"revisions",revision),VIEW_LIMIT);
    if (!text || await sha256Hex(text)!==revision) return null;
    const claim=JSON.parse(text) as OrderedHistoryCandidate;
    if (prettyJson(claim)!==text || !await verifyOrderedHistoryEvidence(scope,claim,hash=>read(fs,file(root,"pages",hash),PAGE_LIMIT))) return null;
    const attempt=await readAttempt(fs,scope,root,revision);
    if (!attempt || await read(fs,file(root,"attempts",revision),PAGE_LIMIT)!==descriptor(claim,revision,attempt.inventoryHash)) return null;
    return claim;
  } catch { return null; }
}

/** Retrieve a verified historical observation and its original inventory context.
 * Listing metadata is not silently replaced by the current inventory.
 */
export async function readVerifiedOrderedObservation(fs:OrderedEvidenceReader,scope:Scope,revision:string) {
  const history=await verifyOrderedRevision(fs,scope,revision);
  if(!history) return null;
  const root=await base(scope);
  const attempt=await readAttempt(fs,scope,root,revision);
  if(!attempt) return null;
  const text=await read(fs,inventoryPath(attempt.inventoryHash),PAGE_LIMIT);
  if(!text || await sha256Hex(text)!==attempt.inventoryHash) return null;
  const inventory=JSON.parse(text) as {conversations:Array<{conversationId:string;title:string|null;memberships:unknown[]}>};
  const listing=inventory.conversations.find(row=>row.conversationId===scope.conversationId);
  if(!listing) return null;
  const first=history.pages[0];
  if(!first) return null;
  const pageText=await read(fs,file(root,"pages",first.sha256),PAGE_LIMIT);
  if(!pageText || await sha256Hex(pageText)!==first.sha256) return null;
  const page:unknown=JSON.parse(pageText);
  const sourceTitle=isJsonObject(page)&&typeof page.title==="string"?page.title:null;
  return {revision,inventorySha256:attempt.inventoryHash,listing,sourceTitle,history};
}

export async function reportOrderedHistory(fs: OrderedEvidenceReader, scope: Scope) {
  const root=await base(scope);
  const paths=await fs.listPaths(root);
  const attempts=new Set<string>(), revisions=new Set<string>(), pages=new Set<string>(), referenced=new Set<string>();
  let unexpectedFiles=0;
  for (const name of paths) {
    const relative=name.slice(root.length+1);
    const match=/^(attempts|pages|revisions)\/([a-f0-9]{64})\.json$/.exec(relative);
    if (!match) { unexpectedFiles++; continue; }
    if (match[1]==="attempts") attempts.add(match[2]!);
    if (match[1]==="revisions") revisions.add(match[2]!);
    if (match[1]==="pages") pages.add(match[2]!);
  }
  const verified:string[]=[], damaged:string[]=[], pending:string[]=[];
  for (const revision of [...new Set([...attempts,...revisions])].sort()) {
    try {
      const attempt=await readAttempt(fs,scope,root,revision);
      for(const p of attempt?.pages??[]) referenced.add(p.sha256);
      if (await verifyOrderedRevision(fs,scope,revision)) verified.push(revision);
      else if (attempts.has(revision) && !await read(fs,file(root,"revisions",revision),VIEW_LIMIT)) {
        // Missing source is recoverable, but existing nonempty corrupted evidence is not.
        for(const p of attempt?.pages??[]) {
          const text=await read(fs,file(root,"pages",p.sha256),PAGE_LIMIT);
          if(text && await sha256Hex(text)!==p.sha256) fail("SOURCE_HASH");
        }
        pending.push(revision);
      } else damaged.push(revision);
    } catch { damaged.push(revision); }
  }
  const unreferencedPages=[...pages].filter(hash=>!referenced.has(hash)).sort();
  return {conversationId:scope.conversationId,representation:"reconstructed_ordered_history" as const,
    branches:"unknown" as const, relationships:"not_supplied" as const, assets:"not_verified" as const,
    verified,pending,damaged,unexpectedFiles,unreferencedPages,
    status:damaged.length||unexpectedFiles||unreferencedPages.length?"damaged":pending.length?"pending":verified.length?"verified":"absent"};
}

/** Explicit mixed report; the legacy graph audit keeps its original semantics
 * and is never upgraded by ordered-history evidence. No combined 'complete' flag.
 */
export async function auditCompatibilityArchive(fs: ArchiveFileSystem, workspaceFingerprint: string, extensionVersion: string) {
  const {ids}=await currentInventory(fs,workspaceFingerprint);
  const graph=await auditArchive({filesystem:fs,extensionVersion});
  const ordered=[];
  const knownRoots=new Set<string>();
  for (const conversationId of [...ids].sort()) {
    const scope={workspaceFingerprint,conversationId};
    knownRoots.add(await base(scope));
    const row=await reportOrderedHistory(fs,scope);
    if (row.status!=="absent") ordered.push(row);
  }
  // Retained/non-current and unknown namespaces must not vanish from a report.
  // Their exact identities can be independently inspected with explicit scope.
  const outsideCurrentInventory=(await fs.listPaths("ordered-histories"))
    .filter(name=>!knownRoots.has(name.split("/").slice(0,3).join("/")));
  return {kind:"chatarchive-local-compatibility-report",workspaceFingerprint,inventory:"source_reconciled",
    account:"unknown",graph,ordered,outsideCurrentInventory};
}
