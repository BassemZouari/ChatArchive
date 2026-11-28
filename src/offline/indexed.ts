import { chmod, lstat } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { connect, transaction, createCatalogDirectory, openCatalog, snapshots, observations, checkSeparate, type Snapshot, type Observation } from "./catalog";
import { externalDirectory } from "./legacy-evidence";
import { openArchive, conversationView, messageText, messageView, type ArchiveRecord } from "./query";
import { parseSourceTimestamp } from "../chatgpt/timestamp";

export class IndexError extends Error {}
const FILE = "search.sqlite";
const APP_ID = 0x43414958;
const VERSION = 1;
const MAX_MESSAGES = 1_000_000;
const MAX_TEXT = 2 * 1024 * 1024 * 1024;
const MAX_RETRIEVAL_BYTES = 16 * 1024 * 1024;
const SHA = /^[a-f0-9]{64}$/;
const schema = [
  "CREATE TABLE meta (id INTEGER PRIMARY KEY CHECK(id=1), catalog TEXT, generation INTEGER NOT NULL, text_bytes INTEGER NOT NULL) STRICT",
  "INSERT INTO meta VALUES(1,NULL,0,0)",
  "CREATE TABLE snapshots (id TEXT PRIMARY KEY, location TEXT NOT NULL UNIQUE, scope TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL, counts TEXT NOT NULL) STRICT",
  "CREATE TABLE conversations (id INTEGER PRIMARY KEY, snapshot_id TEXT NOT NULL REFERENCES snapshots(id), conversationId TEXT NOT NULL, revision TEXT NOT NULL, sourceFile TEXT NOT NULL, sourceOrdinal INTEGER, sourceSha256 TEXT NOT NULL, title TEXT NOT NULL, created REAL, created_token TEXT, updated_token TEXT, currentNodeId TEXT, messageCount INTEGER NOT NULL, UNIQUE(snapshot_id,conversationId)) STRICT",
  "CREATE TABLE projects (conversation INTEGER NOT NULL REFERENCES conversations(id), project TEXT NOT NULL, PRIMARY KEY(conversation,project)) STRICT",
  "CREATE TABLE messages (id INTEGER PRIMARY KEY, conversation INTEGER NOT NULL REFERENCES conversations(id), nodeId TEXT NOT NULL, messageId TEXT NOT NULL, parentNodeId TEXT, childNodeIds TEXT NOT NULL, role TEXT NOT NULL, selected INTEGER NOT NULL, created REAL, created_token TEXT, updated_token TEXT, body TEXT NOT NULL, UNIQUE(conversation,nodeId)) STRICT",
  "CREATE INDEX message_filters ON messages(conversation,role,selected,created)",
  "CREATE INDEX conversation_revision ON conversations(conversationId,revision)",
  "CREATE INDEX project_filter ON projects(project,conversation)",
  "CREATE VIRTUAL TABLE message_fts USING fts5(body,content=messages,content_rowid=id,tokenize='unicode61')",
  "CREATE VIRTUAL TABLE title_fts USING fts5(title,content=conversations,content_rowid=id,tokenize='unicode61')",
].join(";");

type Meta = {catalog: string | null; generation: number; text_bytes: number};
type Conv = Observation & {title:string; created:number|null; created_token:string|null; updated_token:string|null; currentNodeId:string|null; messageCount:number};
type Msg = {nodeId:string; messageId:string; parentNodeId:string|null; childNodeIds:string; role:string; selected:number; created:number|null; created_token:string|null; updated_token:string|null; body:string};
const fields = "conversationId,revision,sourceFile,sourceOrdinal,sourceSha256,title,created,created_token,updated_token,currentNodeId,messageCount";
const messageFields = "nodeId,messageId,parentNodeId,childNodeIds,role,selected,created,created_token,updated_token,body";
const equal = (a:unknown,b:unknown) => JSON.stringify(a) === JSON.stringify(b);
export function meta(db:DatabaseSync):Meta {
  const row = db.prepare("SELECT catalog,generation,text_bytes FROM meta WHERE id=1").get() as Meta|undefined;
  if (!row || !Number.isSafeInteger(row.generation) || row.generation < 0 || row.text_bytes < 0 || row.text_bytes > MAX_TEXT) throw new IndexError("Invalid index metadata");
  return row;
}
async function init(input:string) {
  const root = await createCatalogDirectory(input);
  const filename = path.join(root,FILE);
  const db = connect(filename,false);
  try { transaction(db,()=>{db.exec(schema);db.exec("PRAGMA application_id="+APP_ID+"; PRAGMA user_version="+VERSION);}); }
  finally { db.close(); }
  await chmod(filename,0o600);
  return {index:root,schemaVersion:VERSION};
}
export async function openIndex(input:string,write=false) {
  const root = await externalDirectory(input);
  const filename=path.join(root,FILE);
  const info=await lstat(filename);
  if(!info.isFile() || info.isSymbolicLink()) throw new IndexError("Unsafe index");
  const db=connect(filename,!write);
  try {
    if(db.prepare("PRAGMA application_id").get()?.application_id!==APP_ID || db.prepare("PRAGMA user_version").get()?.user_version!==VERSION) throw new IndexError("Unsupported index");
    meta(db);
    db.function("literal_contains",{deterministic:true},(value,query)=>typeof value==="string" && typeof query==="string" && value.toLowerCase().includes(query) ? 1 : 0);
    return {root,db};
  } catch(error){db.close();throw error;}
}
function projectIds(record:ArchiveRecord):string[] {
  const c=record.conversation;
  const metadata=c.extensions.chatgpt as Record<string,unknown>;
  return [...new Set([...c.memberships.map(m=>m.projectId),metadata.gizmo_id].filter((x):x is string=>typeof x==="string" && x.length>0))].sort();
}
function conversation(record:ArchiveRecord):Conv {
  const c=record.conversation,p=record.provenance;
  return {conversationId:c.conversationId,revision:p.recordSha256,sourceFile:p.sourceFile,sourceOrdinal:p.sourceOrdinal,sourceSha256:p.sourceSha256,
    title:c.title??"",created:c.createTime,created_token:record.originalToken("create_time"),updated_token:record.originalToken("update_time"),currentNodeId:c.currentNodeId,messageCount:c.messages.length};
}
function message(record:ArchiveRecord,m:ArchiveRecord["conversation"]["messages"][number]):Msg {
  return {nodeId:m.nodeId,messageId:m.id,parentNodeId:m.parentId,childNodeIds:JSON.stringify(m.childIds),role:m.role,selected:m.selected?1:0,
    created:m.createTime,created_token:record.originalToken("create_time",m.nodeId),updated_token:record.originalToken("update_time",m.nodeId),body:messageText(m)};
}
function insertRecord(db:DatabaseSync,s:Snapshot,record:ArchiveRecord,budget:{messages:number;bytes:number}) {
  const c=conversation(record);
  budget.bytes+=Buffer.byteLength(c.title);
  budget.messages+=c.messageCount;
  if(budget.messages>MAX_MESSAGES || budget.bytes>MAX_TEXT) throw new IndexError("Index resource limit");
  const id=Number(db.prepare("INSERT INTO conversations(snapshot_id,"+fields+") VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").run(s.id,...Object.values(c) as SQLInputValue[]).lastInsertRowid);
  db.prepare("INSERT INTO title_fts(rowid,title) VALUES(?,?)").run(id,c.title);
  const project=db.prepare("INSERT INTO projects VALUES(?,?)");
  for(const p of projectIds(record)) project.run(id,p);
  const insert=db.prepare("INSERT INTO messages(conversation,"+messageFields+") VALUES(?,?,?,?,?,?,?,?,?,?,?)");
  const fts=db.prepare("INSERT INTO message_fts(rowid,body) VALUES(?,?)");
  for(const m of record.conversation.messages) {
    const row=message(record,m);budget.bytes+=Buffer.byteLength(row.body);
    if(budget.bytes>MAX_TEXT) throw new IndexError("Index text limit");
    const mid=insert.run(id,...Object.values(row) as SQLInputValue[]).lastInsertRowid;
    fts.run(mid,row.body);
  }
}
function compareRecord(db:DatabaseSync,s:Snapshot,r:ArchiveRecord) {
  const c=conversation(r);
  const actual=db.prepare("SELECT id,"+fields+" FROM conversations WHERE snapshot_id=? AND conversationId=?").get(s.id,c.conversationId);
  if(!actual) throw new IndexError("Missing indexed observation");
  const {id,...row}=actual;
  if(!equal(row,c)) throw new IndexError("Indexed conversation mismatch");
  const projects=db.prepare("SELECT project FROM projects WHERE conversation=? ORDER BY project").all(id!).map(x=>x.project).sort();
  if(!equal(projects,projectIds(r))) throw new IndexError("Indexed project mismatch");
  const get=db.prepare("SELECT "+messageFields+" FROM messages WHERE conversation=? AND nodeId=?");
  for(const m of r.conversation.messages) if(!equal(get.get(id!,m.nodeId),message(r,m))) throw new IndexError("Indexed message mismatch");
  if(db.prepare("SELECT count(*) AS n FROM messages WHERE conversation=?").get(id!)?.n!==c.messageCount) throw new IndexError("Unexpected indexed messages");
}
function verifyRegistration(db:DatabaseSync,s:Snapshot,registered:Observation[]) {
  if(!equal(snapshots(db).find(x=>x.id===s.id),s)) throw new IndexError("Index registration mismatch");
  const rows=db.prepare("SELECT conversationId,revision,sourceFile,sourceOrdinal,sourceSha256 FROM conversations WHERE snapshot_id=?").all(s.id)
    .sort((a,b)=>String(a.conversationId)<String(b.conversationId)?-1:String(a.conversationId)>String(b.conversationId)?1:0);
  if(!equal(rows,registered)) throw new IndexError("Indexed provenance mismatch");
}
export async function checkedArchive(root:string,s:Snapshot) {
  const location=await externalDirectory(s.location);
  checkSeparate(root,location);
  const a=await openArchive(location);
  if(a.root!==s.location || a.summary.archiveId!==s.id || a.summary.kind!==s.kind || a.summary.conversationStatus!==s.status ||
     JSON.stringify(a.summary.counts)!==s.counts) throw new IndexError("Registered snapshot mismatch");
  return a;
}
/** Incremental per-snapshot commits. Existing registrations are compared, not rescanned. */
export async function syncIndex(input:string,catalog:string) {
  const {root,db}=await openIndex(input,true);
  let source:Awaited<ReturnType<typeof openCatalog>>|undefined;
  try {
    source=await openCatalog(catalog);
    checkSeparate(root,source.root);
    source.db.exec("BEGIN");
    const all=snapshots(source.db);
    const old=meta(db);
    if(old.catalog!==null && old.catalog!==source.root) throw new IndexError("Index bound to another catalog");
    for(const s of snapshots(db)) if(!all.some(x=>equal(x,s))) throw new IndexError("Registered catalog changed; rebuild separately");
    let added=0,unchanged=0;
    for(const s of all) {
      const registered=observations(source.db,s.id);
      // Serialize writers across async source reads; rollback only this snapshot.
      db.exec("BEGIN IMMEDIATE");
      try {
        const current=meta(db);
        if(current.catalog!==null && current.catalog!==source.root) throw new IndexError("Index bound to another catalog");
        if(snapshots(db).some(x=>x.id===s.id)) {verifyRegistration(db,s,registered);unchanged++;}
        else {
          const a=await checkedArchive(root,s);
          const expected=new Map(registered.map(o=>[o.conversationId,o]));
          const budget={messages:Number(db.prepare("SELECT count(*) AS n FROM messages").get()?.n),bytes:current.text_bytes};
          db.prepare("INSERT INTO snapshots VALUES(?,?,?,?,?,?)").run(s.id,s.location,s.scope,s.kind,s.status,s.counts);
          for await(const r of a.records()) {
            const c=conversation(r);
            const actual={conversationId:c.conversationId,revision:c.revision,sourceFile:c.sourceFile,sourceOrdinal:c.sourceOrdinal,sourceSha256:c.sourceSha256};
            if(!equal(expected.get(c.conversationId),actual)) throw new IndexError("Source observation mismatch");
            expected.delete(c.conversationId);
            insertRecord(db,s,r,budget);
          }
          if(expected.size) throw new IndexError("Missing source observation");
          db.prepare("UPDATE meta SET catalog=?,generation=generation+1,text_bytes=? WHERE id=1").run(source.root,budget.bytes);
          added++;
        }
        db.exec("COMMIT");
      } catch(error){if(db.isTransaction) db.exec("ROLLBACK");throw error;}
    }
    // Bind an empty catalog explicitly, under a write lock.
    transaction(db,()=>{const m=meta(db);if(m.catalog!==null && m.catalog!==source!.root) throw new IndexError("Index bound to another catalog");db.prepare("UPDATE meta SET catalog=? WHERE id=1").run(source!.root);});
    return {added,unchanged,generation:meta(db).generation,snapshots:all.length,partial:all.some(s=>s.status==="partial")};
  } finally {source?.db.close();db.close();}
}
export type SearchRequest = {query:string;unit:"messages"|"conversations";mode:"literal"|"phrase"|"tokens";scope?:string|undefined;project?:string|undefined;role?:string|undefined;branch?:"all"|"selected"|undefined;from?:number|undefined;to?:number|undefined;conversation?:string|undefined;revision?:string|undefined;snapshot?:string|undefined;limit?:number|undefined;offset?:number|undefined;generation?:number|undefined};
function validateSearch(r:SearchRequest) {
  if(typeof r.query!=="string" || !r.query.trim() || r.query.length>512 || r.query.includes("\0")) throw new IndexError("Invalid search query");
  if(!["messages","conversations"].includes(r.unit) || !["literal","phrase","tokens"].includes(r.mode) || (r.branch!==undefined && !["all","selected"].includes(r.branch))) throw new IndexError("Invalid search mode");
  if(r.unit==="conversations" && r.role!==undefined) throw new IndexError("Role filter requires messages");
  if(r.role!==undefined && !["user","assistant","system","tool","unknown"].includes(r.role)) throw new IndexError("Invalid role");
  for(const v of [r.scope,r.project,r.conversation]) if(v!==undefined && (typeof v!=="string" || !v.length || v.length>512 || v.includes("\0"))) throw new IndexError("Invalid filter");
  for(const v of [r.revision,r.snapshot]) if(v!==undefined && !SHA.test(v)) throw new IndexError("Invalid hash");
  for(const v of [r.from,r.to]) if(v!==undefined && !Number.isFinite(v)) throw new IndexError("Invalid date");
  if(r.from!==undefined && r.to!==undefined && r.from>=r.to) throw new IndexError("Invalid date range");
  const limit=r.limit??20,offset=r.offset??0;
  if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(offset)||offset<0||offset>10000 || (offset>0 && !Number.isSafeInteger(r.generation))) throw new IndexError("Invalid pagination");
  return {limit,offset};
}
const quoted=(s:string)=>'"'+s.replaceAll('"','""')+'"';
function ftsQuery(r:SearchRequest) {
  return r.mode==="tokens"?r.query.trim().split(/\s+/u).map(quoted).join(" AND "):quoted(r.query);
}
/** Cached discovery only. No source reads or integrity claims on this fast path. */
export function searchDatabase(db:DatabaseSync,r:SearchRequest) {
  const {limit,offset}=validateSearch(r);
  const m=meta(db);
  if(r.generation!==undefined && r.generation!==m.generation) throw new IndexError("Index generation changed; restart pagination");
  const args:SQLInputValue[]=[];
  const where:string[]=[];
  const msg=r.unit==="messages";
  const branch=r.branch==="selected";
  const fts=r.mode!=="literal";
  const q=fts?ftsQuery(r):r.query.toLowerCase();
  let from="conversations c JOIN snapshots s ON s.id=c.snapshot_id";
  let rank="0.0";
  if(msg) {
    from+=" JOIN messages m ON m.conversation=c.id";
    if(fts) {from+=" JOIN message_fts ON message_fts.rowid=m.id";where.push("message_fts MATCH ?");rank="bm25(message_fts)";}
    else where.push("literal_contains(m.body,?)=1");
    args.push(q);
    if(branch) where.push("m.selected=1");
  } else if(fts) {
    where.push("(c.id IN (SELECT rowid FROM title_fts WHERE title_fts MATCH ?) OR c.id IN (SELECT m.conversation FROM message_fts JOIN messages m ON m.id=message_fts.rowid WHERE message_fts MATCH ?"+(branch?" AND m.selected=1":"")+"))");
    args.push(q,q);
  } else {
    where.push("(literal_contains(c.title,?)=1 OR EXISTS(SELECT 1 FROM messages m WHERE m.conversation=c.id AND literal_contains(m.body,?)=1"+(branch?" AND m.selected=1":"")+"))");
    args.push(q,q);
  }
  function filter(sql:string,value:SQLInputValue|undefined){if(value!==undefined){where.push(sql);args.push(value);}}
  filter("s.scope=?",r.scope);filter("c.snapshot_id=?",r.snapshot);filter("c.conversationId=?",r.conversation);filter("c.revision=?",r.revision);
  filter("EXISTS(SELECT 1 FROM projects p WHERE p.conversation=c.id AND p.project=?)",r.project);
  if(msg)filter("m.role=?",r.role);
  filter((msg?"m":"c")+".created>=?",r.from);filter((msg?"m":"c")+".created<?",r.to);
  const columns="s.scope,s.status AS sourceStatus,c.snapshot_id AS snapshotId,c.conversationId,c.revision,c.sourceFile,c.sourceOrdinal,c.sourceSha256,substr(c.title,1,512) AS title";
  const extra=msg?",m.nodeId,m.messageId,m.role,m.selected,m.created,m.created_token AS originalCreated,m.updated_token AS originalUpdated,substr(m.body,1,512) AS preview,length(m.body)>512 AS previewTruncated":",c.created,c.created_token AS originalCreated,c.updated_token AS originalUpdated,c.messageCount";
  const sql="SELECT "+columns+extra+","+rank+" AS rank FROM "+from+" WHERE "+where.join(" AND ")+" ORDER BY rank,c.snapshot_id,c.conversationId"+(msg?",m.nodeId":"")+" LIMIT ? OFFSET ?";
  const rows=db.prepare(sql).all(...args,limit+1,offset);
  const more=rows.length>limit;if(more)rows.pop();
  return {verification:"indexed_not_reverified",accountCompleteness:"unknown",coverage:"last_successful_index_commits",generation:m.generation,mode:r.mode,unit:r.unit,rows,count:rows.length,nextOffset:more&&offset+limit<=10000?offset+limit:null,paginationLimitReached:more&&offset+limit>10000,partial:snapshots(db).some(s=>s.status==="partial")};
}
export async function searchIndex(input:string,request:SearchRequest) {
  const {db}=await openIndex(input);
  try {db.exec("BEGIN");return searchDatabase(db,request);} finally {db.close();}
}
/** Refuse oversized complete results; do not silently truncate authoritative content. */
function bounded<T>(value:T):T {
  if(Buffer.byteLength(JSON.stringify(value))>MAX_RETRIEVAL_BYTES)throw new IndexError("Retrieval exceeds 16 MiB; narrow the context or use snapshot export");
  return value;
}
export async function indexStatus(input:string) {
  const {root,db}=await openIndex(input);
  let source:Awaited<ReturnType<typeof openCatalog>>|undefined;
  try {
    db.exec("BEGIN");
    const m=meta(db), indexed=snapshots(db);
    let pending:number|null=null,registrationState="unbound";
    if(m.catalog) {
      source=await openCatalog(m.catalog);checkSeparate(root,source.root);
      source.db.exec("BEGIN");
      const all=snapshots(source.db);
      if(indexed.some(s=>!all.some(x=>equal(x,s))))throw new IndexError("Catalog registration changed; rebuild separately");
      pending=all.length-indexed.length;
      registrationState="registration_metadata_only";
    }
    const projects=db.prepare("SELECT DISTINCT s.scope,p.project FROM projects p JOIN conversations c ON c.id=p.conversation JOIN snapshots s ON s.id=c.snapshot_id ORDER BY s.scope,p.project LIMIT 1001").all();
    const projectsTruncated=projects.length>1000;if(projectsTruncated)projects.pop();
    return {verification:"indexed_not_reverified",registrationState,generation:m.generation,snapshots:indexed.length,pendingSnapshots:pending,
      observations:Number(db.prepare("SELECT count(*) AS n FROM conversations").get()?.n),messages:Number(db.prepare("SELECT count(*) AS n FROM messages").get()?.n),textBytes:m.text_bytes,projects,projectsTruncated,accountCompleteness:"unknown",partial:pending!==0||indexed.some(s=>s.status==="partial")};
  } finally {source?.db.close();db.close();}
}
export type ConversationRequest={snapshot:string;conversation:string;branch?:"all"|"selected"|undefined};
export async function retrieveConversation(input:string,r:ConversationRequest) {
  if(!SHA.test(r.snapshot)||!r.conversation||r.conversation.length>512||(r.branch!==undefined&&!["all","selected"].includes(r.branch)))throw new IndexError("Invalid conversation identity");
  const {root,db}=await openIndex(input);
  try {
    db.exec("BEGIN");
    const s=snapshots(db).find(x=>x.id===r.snapshot);
    const row=db.prepare("SELECT revision FROM conversations WHERE snapshot_id=? AND conversationId=?").get(r.snapshot,r.conversation);
    if(!s||!row)throw new IndexError("Unknown indexed conversation");
    const a=await checkedArchive(root,s);
    for await(const record of a.records(r.conversation)) {
      if(record.provenance.recordSha256!==row.revision)throw new IndexError("Revision changed");
      const c=record.conversation,branch=r.branch??"all";
      const nodes=new Map(c.nodes.map(n=>[n.id,n])),byNode=new Map(c.messages.map(m=>[m.nodeId,m]));
      let messages=c.messages;
      if(branch==="selected"){
        const selected:typeof messages=[];let id=c.currentNodeId;const seen=new Set<string>();
        while(id!==null){const n=nodes.get(id);if(!n||seen.has(id))throw new IndexError("Invalid graph path");seen.add(id);const m=byNode.get(id);if(m)selected.push(m);id=n.parentId;}
        messages=selected.reverse();
      }
      return bounded({verification:"snapshot_reverified",scope:s.scope,sourceStatus:s.status,accountCompleteness:"unknown",branch,
        conversation:conversationView(record),rootNodeIds:c.rootNodeIds,nodes:c.nodes.map(({id,messageId,parentId,childIds})=>({id,messageId,parentId,childIds})),messages:messages.map(m=>messageView(record,m)),findings:c.findings,partial:s.status==="partial"});
    }
    throw new IndexError("Missing verified conversation");
  } finally {db.close();}
}
export type RetrievalRequest={snapshot:string;conversation:string;node:string;before?:number|undefined;after?:number|undefined;leaf?:string|undefined};
export async function retrieveMessage(input:string,r:RetrievalRequest) {
  if(!SHA.test(r.snapshot)||!r.conversation||!r.node||[r.conversation,r.node,r.leaf??""].some(x=>x.length>512))throw new IndexError("Invalid retrieval identity");
  const before=r.before??0,after=r.after??0;
  if(![before,after].every(x=>Number.isSafeInteger(x)&&x>=0&&x<=20))throw new IndexError("Invalid context bound");
  const {root,db}=await openIndex(input);
  try {
    db.exec("BEGIN");
    const s=snapshots(db).find(x=>x.id===r.snapshot);
    const row=db.prepare("SELECT c.revision,m.messageId FROM conversations c JOIN messages m ON m.conversation=c.id WHERE c.snapshot_id=? AND c.conversationId=? AND m.nodeId=?").get(r.snapshot,r.conversation,r.node);
    if(!s||!row)throw new IndexError("Unknown indexed message");
    const a=await checkedArchive(root,s);
    for await(const record of a.records(r.conversation)) {
      if(record.provenance.recordSha256!==row.revision)throw new IndexError("Revision changed");
      const c=record.conversation;
      const nodes=new Map(c.nodes.map(n=>[n.id,n]));
      const messages=new Map(c.messages.map(m=>[m.nodeId,m]));
      const anchor=messages.get(r.node);
      if(!anchor||anchor.id!==row.messageId)throw new IndexError("Message identity mismatch");
      const pathTo=(leaf:string)=>{const ids:string[]=[];const seen=new Set<string>();let id:string|null=leaf;while(id!==null){const n=nodes.get(id);if(!n||seen.has(id))throw new IndexError("Invalid graph path");seen.add(id);ids.push(id);id=n.parentId;}return ids.reverse();};
      const leaf=r.leaf??(anchor.selected?c.currentNodeId??r.node:r.node);
      const ids=pathTo(leaf);if(!ids.includes(r.node))throw new IndexError("Requested leaf does not descend from anchor");
      const ordered=ids.flatMap(id=>{const msg=messages.get(id);return msg?[msg]:[];});
      const at=ordered.findIndex(m=>m.nodeId===r.node);
      return bounded({verification:"snapshot_reverified",accountCompleteness:"unknown",scope:s.scope,sourceStatus:s.status,anchor:messageView(record,anchor),pathLeaf:leaf,context:ordered.slice(Math.max(0,at-before),at+after+1).map(m=>messageView(record,m)),partial:s.status==="partial"});
    }
    throw new IndexError("Missing verified message");
  } finally {db.close();}
}
export async function verifyIndex(input:string) {
  const {root,db}=await openIndex(input,true);
  let source:Awaited<ReturnType<typeof openCatalog>>|undefined;
  try {
    db.exec("BEGIN IMMEDIATE");
    if(db.prepare("PRAGMA integrity_check").get()?.integrity_check!=="ok" || db.prepare("PRAGMA foreign_key_check").get()!==undefined)throw new IndexError("Damaged index database");
    db.exec("INSERT INTO title_fts(title_fts,rank) VALUES('integrity-check',1); INSERT INTO message_fts(message_fts,rank) VALUES('integrity-check',1)");
    const m=meta(db);
    if(!m.catalog)throw new IndexError("Index not bound");
    source=await openCatalog(m.catalog);
    checkSeparate(root,source.root);
    source.db.exec("BEGIN");
    const all=snapshots(source.db), indexed=snapshots(db);
    let count=0,messages=0,bytes=0;
    for(const s of indexed) {
      if(!all.some(x=>equal(x,s)))throw new IndexError("Catalog registration changed");
      verifyRegistration(db,s,observations(source.db,s.id));
      const a=await checkedArchive(root,s);
      for await(const r of a.records()) {compareRecord(db,s,r);count++;messages+=r.conversation.messages.length;bytes+=Buffer.byteLength(r.conversation.title??"");for(const msg of r.conversation.messages)bytes+=Buffer.byteLength(messageText(msg));}
    }
    if(db.prepare("SELECT count(*) AS n FROM conversations").get()?.n!==count || db.prepare("SELECT count(*) AS n FROM messages").get()?.n!==messages || bytes!==m.text_bytes)throw new IndexError("Index totals mismatch");
    return {verification:"index_and_indexed_snapshots_reverified",generation:m.generation,snapshots:indexed.length,pendingSnapshots:all.length-indexed.length,observations:count,messages,accountCompleteness:"unknown",partial:all.length!==indexed.length||all.some(s=>s.status==="partial")};
  } finally {source?.db.close();if(db.isTransaction)db.exec("ROLLBACK");db.close();}
}
export const INDEX_COMMANDS=["index-init","index-sync","index-search","index-message","index-conversation","index-status","index-verify"];
function date(value:string|undefined){if(value===undefined)return undefined;const n=parseSourceTimestamp(/^\d{4}-\d{2}-\d{2}$/.test(value)?value+"T00:00:00Z":value);if(n===null)throw new IndexError("Invalid date");return n;}
export async function runIndex(command:string,args:string[]):Promise<number> {
  const [input,...tail]=args;if(!input)throw new IndexError("Index path required");
  let result:unknown;
  if(command==="index-init"&&tail.length===0)result=await init(input);
  else if(command==="index-sync"&&tail.length===1)result=await syncIndex(input,tail[0]!);
  else if(command==="index-verify"&&tail.length===0)result=await verifyIndex(input);
  else if(command==="index-status"&&tail.length===0)result=await indexStatus(input);
  else if(command==="index-search") {
    const {values:v}=parseArgs({args:tail,options:{query:{type:"string"},unit:{type:"string"},mode:{type:"string"},scope:{type:"string"},project:{type:"string"},role:{type:"string"},branch:{type:"string"},from:{type:"string"},to:{type:"string"},conversation:{type:"string"},revision:{type:"string"},snapshot:{type:"string"},limit:{type:"string"},offset:{type:"string"},generation:{type:"string"}},strict:true});
    result=await searchIndex(input,{query:v.query??"",unit:(v.unit??"messages") as SearchRequest["unit"],mode:(v.mode??"literal") as SearchRequest["mode"],scope:v.scope,project:v.project,role:v.role,branch:v.branch as SearchRequest["branch"],from:date(v.from),to:date(v.to),conversation:v.conversation,revision:v.revision,snapshot:v.snapshot,limit:v.limit===undefined?undefined:Number(v.limit),offset:v.offset===undefined?undefined:Number(v.offset),generation:v.generation===undefined?undefined:Number(v.generation)});
  } else if(command==="index-conversation") {
    const [snapshot,conversation,...options]=tail;
    const {values:v}=parseArgs({args:options,options:{branch:{type:"string"}},strict:true});
    if(!snapshot||!conversation)throw new IndexError("Conversation identity required");
    result=await retrieveConversation(input,{snapshot,conversation,branch:v.branch as ConversationRequest["branch"]});
  } else if(command==="index-message") {
    const [snapshot,conversation,node,...options]=tail;
    const {values:v}=parseArgs({args:options,options:{before:{type:"string"},after:{type:"string"},leaf:{type:"string"}},strict:true});
    if(!snapshot||!conversation||!node)throw new IndexError("Message identity required");
    result=await retrieveMessage(input,{snapshot,conversation,node,before:v.before===undefined?undefined:Number(v.before),after:v.after===undefined?undefined:Number(v.after),leaf:v.leaf});
  } else throw new IndexError("Invalid index arguments");
  console.log(JSON.stringify(result,null,2));
  return (result as {partial?:boolean}).partial?2:0;
}
