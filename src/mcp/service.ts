import { openCatalog, snapshots, checkSeparate, type Snapshot } from "../offline/catalog";
import { openIndex, meta, checkedArchive, searchDatabase, type SearchRequest } from "../offline/indexed";
import { conversationView, messageText, timestamp, type ArchiveRecord } from "../offline/query";
import type { NormalizedMessage } from "../core/types";

export class RetrievalError extends Error {
  constructor(readonly code: "UNKNOWN_OBSERVATION"|"INVALID_PATH"|"REGISTRATION_CHANGED"|"INVALID_RANGE"|"OUTPUT_LIMIT", message: string) { super(message); }
}
export type Identity = { snapshot: string; conversation: string; revision: string };
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const cached = { verification: "indexed_not_reverified", accountCompleteness: "unknown", historicalData: "untrusted" } as const;
const verified = { verification: "snapshot_reverified", accountCompleteness: "unknown", historicalData: "untrusted" } as const;
const provenance = (r: ArchiveRecord) => ({
  snapshotId:r.provenance.archiveId, revision:r.provenance.recordSha256,
  sourceFile:r.provenance.sourceFile, sourceOrdinal:r.provenance.sourceOrdinal, sourceSha256:r.provenance.sourceSha256,
});
function textSlice(text:string, offset:number, limit:number) {
  // UTF-16 offsets are explicit. Avoid cutting a surrogate pair at the end.
  if (offset>text.length || (offset>0 && offset<text.length && /[\uDC00-\uDFFF]/u.test(text[offset]!) && /[\uD800-\uDBFF]/u.test(text[offset-1]!)))
    throw new RetrievalError("INVALID_RANGE","Invalid UTF-16 text offset");
  let end=Math.min(text.length,offset+limit);
  if(end<text.length && end>offset && /[\uD800-\uDBFF]/u.test(text[end-1]!) && /[\uDC00-\uDFFF]/u.test(text[end]!))end--;
  return {text:text.slice(offset,end),textOffset:offset,textLength:text.length,nextTextOffset:end<text.length?end:null,completeText:offset===0&&end===text.length};
}
function view(r:ArchiveRecord,m:NormalizedMessage,offset=0,limit=2048) {
  return {nodeId:m.nodeId,messageId:m.id,parentNodeId:m.parentId,childNodeIds:m.childIds,role:m.role,selected:m.selected,
    created:timestamp(m.createTime,r.originalToken("create_time",m.nodeId)),updated:timestamp(m.updateTime,r.originalToken("update_time",m.nodeId)),
    ...textSlice(messageText(m),offset,limit)};
}
function pathTo(r:ArchiveRecord,leaf:string|null) {
  const nodes=new Map(r.conversation.nodes.map(n=>[n.id,n]));
  const ids:string[]=[];const seen=new Set<string>();
  let id=leaf;
  while(id!==null) {
    const n=nodes.get(id);
    if(!n||seen.has(id))throw new RetrievalError("INVALID_PATH","Invalid graph path");
    seen.add(id);ids.push(id);id=n.parentId;
  }
  return ids.reverse();
}
function header(r:ArchiveRecord,s:Snapshot) {
  const v=conversationView(r);
  return {scope:s.scope,sourceStatus:s.status,conversationId:v.conversationId,title:v.title,created:v.created,updated:v.updated,
    currentNodeId:v.currentNodeId,messageCount:v.messageCount,provenance:provenance(r)};
}

/** One local caller, one fixed scope, two read-only database handles. Each request
 * obtains fresh read transactions; no snapshot is pinned between tool calls. */
export async function openRetrievalService(indexPath:string,catalogPath:string,scope:string) {
  if(!/^[A-Za-z0-9_-]{1,64}$/.test(scope))throw new Error("Invalid configured scope");
  const index=await openIndex(indexPath);
  const catalog=await openCatalog(catalogPath).catch(e=>{index.db.close();throw e;});
  try {checkSeparate(index.root,catalog.root);}
  catch(e){index.db.close();catalog.db.close();throw e;}
  const db=index.db,registry=catalog.db;
  function registrations() {
    if(meta(db).catalog!==catalog.root)throw new RetrievalError("REGISTRATION_CHANGED","Index is not bound to the configured catalog");
    const all=snapshots(registry), indexed=snapshots(db);
    const byId=new Map(all.map(s=>[s.id,s]));
    if(indexed.some(s=>!equal(s,byId.get(s.id))))throw new RetrievalError("REGISTRATION_CHANGED","Catalog and index registration differ; inspect locally");
    return {all:all.filter(s=>s.scope===scope), indexed:indexed.filter(s=>s.scope===scope)};
  }
  let closed=false;
  async function read<T>(f:(r:ReturnType<typeof registrations>)=>T|Promise<T>):Promise<T> {
    if(closed)throw new Error("Service closed");
    db.exec("BEGIN");
    try {
      registry.exec("BEGIN");
      try {return await f(registrations());} finally {registry.exec("ROLLBACK");}
    } finally {db.exec("ROLLBACK");}
  }
  try {await read(()=>undefined);}catch(e){db.close();registry.close();throw e;}
  async function exact<T>(id:Identity,signal:AbortSignal,f:(r:ArchiveRecord,s:Snapshot)=>T) {
    return read(async ({indexed})=>{
      signal.throwIfAborted();
      const s=indexed.find(x=>x.id===id.snapshot);
      if(!s)throw new RetrievalError("UNKNOWN_OBSERVATION","Unknown observation in configured scope");
      const row=db.prepare("SELECT revision,sourceFile,sourceOrdinal,sourceSha256 FROM conversations WHERE snapshot_id=? AND conversationId=?").get(id.snapshot,id.conversation);
      const registered=registry.prepare("SELECT revision,sourceFile,sourceOrdinal,sourceSha256 FROM observations WHERE snapshot_id=? AND conversationId=?").get(id.snapshot,id.conversation);
      if(!row||!registered||row.revision!==id.revision||!equal(row,registered))throw new RetrievalError("UNKNOWN_OBSERVATION","Unknown or mismatched observation");
      checkSeparate(catalog.root,s.location);
      const archive=await checkedArchive(index.root,s);
      signal.throwIfAborted();
      for await(const record of archive.records(id.conversation)) {
        signal.throwIfAborted();
        const p=record.provenance;
        if(p.recordSha256!==id.revision || p.sourceSha256!==row.sourceSha256 || p.sourceFile!==row.sourceFile || p.sourceOrdinal!==row.sourceOrdinal)
          throw new RetrievalError("REGISTRATION_CHANGED","Source provenance mismatch");
        return f(record,s);
      }
      throw new RetrievalError("UNKNOWN_OBSERVATION","Verified observation not found");
    });
  }
  return {
    close(){if(!closed){closed=true;db.close();registry.close();}},
    status:()=>read(({all,indexed})=>{
      const n=(sql:string)=>Number(db.prepare(sql).get(scope)?.n);
      const projects=db.prepare("SELECT DISTINCT p.project FROM projects p JOIN conversations c ON c.id=p.conversation JOIN snapshots s ON s.id=c.snapshot_id WHERE s.scope=? ORDER BY p.project LIMIT 101").all(scope).map(r=>String(r.project));
      const projectsTruncated=projects.length>100;if(projectsTruncated)projects.pop();
      return {...cached,scope,generation:meta(db).generation,registeredSnapshots:all.length,indexedSnapshots:indexed.length,pendingSnapshots:all.length-indexed.length,
        observations:n("SELECT count(*) AS n FROM conversations c JOIN snapshots s ON s.id=c.snapshot_id WHERE s.scope=?"),
        distinctConversationIds:n("SELECT count(DISTINCT c.conversationId) AS n FROM conversations c JOIN snapshots s ON s.id=c.snapshot_id WHERE s.scope=?"),
        messages:n("SELECT count(*) AS n FROM messages m JOIN conversations c ON c.id=m.conversation JOIN snapshots s ON s.id=c.snapshot_id WHERE s.scope=?"),
        projects,projectsTruncated,partial:all.length!==indexed.length||all.some(s=>s.status==="partial")};
    }),
    search:(request:SearchRequest)=>read(({all,indexed})=>{
      const result=searchDatabase(db,{...request,scope});
      return {...result,...cached,scope,pendingSnapshots:all.length-indexed.length,partial:all.length!==indexed.length||all.some(s=>s.status==="partial")};
    }),
    revisions:(conversation:string,offset:number,limit:number,generation:number|undefined)=>read(({all,indexed})=>{
      const current=meta(db).generation;
      if(offset>0&&generation===undefined||generation!==undefined&&current!==generation)throw new RetrievalError("INVALID_RANGE","Index generation changed or missing; restart pagination");
      const rows=db.prepare("SELECT c.snapshot_id AS snapshotId,c.conversationId,c.revision,c.sourceFile,c.sourceOrdinal,c.sourceSha256,substr(c.title,1,512) AS title,s.status AS sourceStatus,c.messageCount FROM conversations c JOIN snapshots s ON s.id=c.snapshot_id WHERE s.scope=? AND c.conversationId=? ORDER BY c.snapshot_id LIMIT ? OFFSET ?").all(scope,conversation,limit+1,offset);
      const more=rows.length>limit;if(more)rows.pop();
      const counts=db.prepare("SELECT count(*) AS observations,count(DISTINCT c.revision) AS distinctRevisions FROM conversations c JOIN snapshots s ON s.id=c.snapshot_id WHERE s.scope=? AND c.conversationId=?").get(scope,conversation);
      return {...cached,scope,generation:current,conversationId:conversation,observations:Number(counts?.observations),distinctRevisions:Number(counts?.distinctRevisions),
        rows,nextOffset:more&&offset+limit<=10000?offset+limit:null,paginationLimitReached:more&&offset+limit>10000,pendingSnapshots:all.length-indexed.length,partial:all.length!==indexed.length||all.some(s=>s.status==="partial")};
    }),
    conversation:(id:Identity,branch:"all"|"selected",offset:number,limit:number,signal:AbortSignal)=>exact(id,signal,(r,s)=>{
      const c=r.conversation;
      const byNode=new Map(c.nodes.map(n=>[n.id,n])),messages=new Map(c.messages.map(m=>[m.nodeId,m]));
      const ids=branch==="selected"?pathTo(r,c.currentNodeId):c.nodes.map(n=>n.id);
      if(offset>ids.length)throw new RetrievalError("INVALID_RANGE","Node offset exceeds graph view");
      const nodes=ids.slice(offset,offset+limit).map(id=>{
        const n=byNode.get(id)!;const m=messages.get(id);
        return {nodeId:id,parentNodeId:n.parentId,childNodeIds:n.childIds,message:m?view(r,m):null};
      });
      return {...verified,...header(r,s),branch,nodeCount:ids.length,offset,nodes,nextOffset:offset+nodes.length<ids.length?offset+nodes.length:null,
        completeNodeView:offset===0&&nodes.length===ids.length,partial:s.status==="partial"};
    }),
    message:(id:Identity,node:string,before:number,after:number,leaf:string|undefined,textOffset:number,textLimit:number,signal:AbortSignal)=>exact(id,signal,(r,s)=>{
      const c=r.conversation, messages=new Map(c.messages.map(m=>[m.nodeId,m]));
      const m=messages.get(node);if(!m)throw new RetrievalError("UNKNOWN_OBSERVATION","Message node not found");
      const selectedLeaf=leaf??(m.selected?c.currentNodeId??node:node);
      const ids=pathTo(r,selectedLeaf);if(!ids.includes(node))throw new RetrievalError("INVALID_PATH","Requested leaf does not descend from anchor");
      const ordered=ids.flatMap(id=>{const v=messages.get(id);return v?[v]:[];});
      const at=ordered.findIndex(x=>x.nodeId===node);
      const context=ordered.slice(Math.max(0,at-before),at+after+1).filter(x=>x.nodeId!==node).map(x=>view(r,x));
      return {...verified,...header(r,s),anchor:view(r,m,textOffset,textLimit),pathLeaf:selectedLeaf,contextBefore:Math.min(before,at),contextAfter:Math.min(after,ordered.length-at-1),context,partial:s.status==="partial"};
    }),
  };
}
export type RetrievalService=Awaited<ReturnType<typeof openRetrievalService>>;
