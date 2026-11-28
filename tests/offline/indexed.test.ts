import { execFileSync, execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { conversationDetail } from "../fixtures/chatgpt";
import { recordPath } from "../../src/offline/importer";

const cli=path.resolve("dist/offline/cli.mjs");
const exec=promisify(execFile);
beforeAll(()=>execFileSync(process.execPath,["scripts/build-offline.mjs"]));
function run(code:number,...args:string[]) {
  const result=spawnSync(process.execPath,[cli,...args],{encoding:"utf8",maxBuffer:16*1024*1024});
  expect(result.status,result.stderr).toBe(code);
  return code!==1&&result.stdout?JSON.parse(result.stdout):undefined;
}
async function snapshot(root:string,name:string,data:unknown,code=0) {
  const input=path.join(root,name+"-input"),archive=path.join(root,name+"-snapshot");
  await mkdir(input);
  await writeFile(path.join(input,name+".json"),JSON.stringify(data).replace('"create_time":1700000001','"create_time":1700000001.123456789'));
  run(code,"import-pionxzh",input,archive);
  return {archive,id:JSON.parse(await readFile(path.join(archive,"archive.json"),"utf8")).snapshotId as string};
}
async function tree(root:string) {
  const result=new Map<string,string>();
  for(const f of await readdir(root,{recursive:true,withFileTypes:true}))if(f.isFile()){
    const file=path.join(f.parentPath,f.name);result.set(path.relative(root,file),(await readFile(file)).toString("base64"));
  }
  return result;
}
describe("persistent indexed retrieval",()=>{
  it("indexes exact observations, filters, paginates, retrieves graph paths and refuses stale evidence",async()=>{
    const root=await mkdtemp(path.join(tmpdir(),"chatarchive-indexed-"));
    try {
      const raw=conversationDetail({title:"Synthetic needle"});
      raw.mapping["user-1"]!.message!.content.parts=["Hello needle café, literal OR expression"];
      raw.mapping["assistant-1"]!.message!.content.parts=["Needle selected response"];
      raw.mapping["alternate"]={...raw.mapping["assistant-1"]!,id:"alternate",message:{...raw.mapping["assistant-1"]!.message!,id:"alternate-message",create_time:null,content:{content_type:"text",parts:["Needle alternate branch"]}}};
      raw.mapping["user-1"]!.children.push("alternate");
      const input={...raw,gizmo_id:"project-fixture"};
      const a=await snapshot(root,"a",[input]),b=await snapshot(root,"b",[input]),c=await snapshot(root,"c",[{...input,title:"Changed needle"}]);
      const catalog=path.join(root,"catalog"),index=path.join(root,"index");
      run(0,"catalog-init",catalog);
      run(0,"catalog-register",catalog,a.archive,"--scope","personal");
      const before=await tree(catalog),evidence=await tree(a.archive);
      run(0,"index-init",index);
      run(1,"index-init",path.join(catalog,"nested"));
      expect(run(2,"index-status",index).registrationState).toBe("unbound");
      expect(run(0,"index-sync",index,catalog)).toMatchObject({added:1,generation:1});
      expect(await tree(catalog)).toEqual(before);
      expect(run(0,"index-verify",index)).toMatchObject({messages:3,observations:1,pendingSnapshots:0});
      expect(run(0,"index-status",index).projects).toEqual([{scope:"personal",project:"project-fixture"}]);
      const search=(...args:string[])=>run(0,"index-search",index,...args);
      const first=search("--query","NEEDLE","--limit","1");
      expect(first).toMatchObject({verification:"indexed_not_reverified",count:1,nextOffset:1,generation:1});
      const second=search("--query","needle","--limit","1","--offset","1","--generation","1");
      expect(second.rows[0].nodeId).not.toBe(first.rows[0].nodeId);
      run(1,"index-search",index,"--query","needle","--offset","1");
      expect(search("--query","needle","--branch","selected").count).toBe(2);
      expect(search("--query","needle","--role","assistant","--project","project-fixture","--scope","personal").count).toBe(2);
      expect(search("--query","CAFÉ").count).toBe(1);
      expect(search("--query","literal OR expression","--mode","literal").count).toBe(1);
      expect(search("--query","needle selected","--mode","phrase").count).toBe(1);
      expect(search("--query","selected needle","--mode","tokens").count).toBe(1);
      expect(search("--query","needle OR no_such_token","--mode","tokens").count).toBe(0);
      expect(search("--query",'" OR * --',"--mode","phrase").count).toBe(1);
      expect(search("--query","needle","--unit","conversations").count).toBe(1);
      expect(search("--query","needle","--unit","conversations","--mode","phrase").count).toBe(1);
      const dated=search("--query","needle","--from","2023-11-14T22:13:21Z","--to","2023-11-14T22:13:22Z");
      expect(dated.rows.map((x:{nodeId:string})=>x.nodeId)).toEqual(["user-1"]);
      expect(dated.rows[0].originalCreated).toBe("1700000001.123456789");
      const selected=run(0,"index-message",index,a.id,"conversation-1","user-1","--after","2");
      expect(selected).toMatchObject({verification:"snapshot_reverified",pathLeaf:"assistant-1"});
      expect(selected.context.map((x:{nodeId:string})=>x.nodeId)).toEqual(["user-1","assistant-1"]);
      const alternative=run(0,"index-message",index,a.id,"conversation-1","user-1","--leaf","alternate","--after","2");
      expect(alternative.context.map((x:{nodeId:string})=>x.nodeId)).toEqual(["user-1","alternate"]);
      expect(run(0,"index-message",index,a.id,"conversation-1","alternate","--before","1","--after","2").context.map((x:{nodeId:string})=>x.nodeId)).toEqual(["user-1","alternate"]);
      run(1,"index-message",index,a.id,"conversation-1","alternate","--leaf","assistant-1");
      const detail=run(0,"index-conversation",index,a.id,"conversation-1","--branch","selected");
      expect(detail.messages.map((x:{nodeId:string})=>x.nodeId)).toEqual(["user-1","assistant-1"]);
      expect(detail.nodes).toHaveLength(4);
      run(0,"catalog-register",catalog,b.archive,"--scope","personal");
      run(0,"catalog-register",catalog,c.archive,"--scope","other");
      expect(run(2,"index-status",index).pendingSnapshots).toBe(2);
      const sync=await Promise.all([exec(process.execPath,[cli,"index-sync",index,catalog]),exec(process.execPath,[cli,"index-sync",index,catalog]),exec(process.execPath,[cli,"index-search",index,"--query","needle","--limit","1"])]);
      expect(sync.slice(0,2).map(x=>JSON.parse(x.stdout).added).reduce((a,b)=>a+b,0)).toBe(2);
      expect([1,2,3]).toContain(JSON.parse(sync[2]!.stdout).generation);
      expect(run(0,"index-sync",index,catalog)).toMatchObject({added:0,unchanged:3,generation:3});
      run(1,"index-search",index,"--query","needle","--offset","1","--generation","1");
      expect(search("--query","needle","--unit","conversations","--scope","personal").count).toBe(2);
      const all=search("--query","needle","--unit","conversations");
      expect(all.count).toBe(3);expect(new Set(all.rows.map((x:{revision:string})=>x.revision)).size).toBe(2);
      expect(search("--query","needle","--unit","conversations","--revision",all.rows[0].revision).count).toBe(all.rows.filter((x:{revision:string})=>x.revision===all.rows[0].revision).length);
      expect(run(0,"index-verify",index)).toMatchObject({observations:3,messages:9,pendingSnapshots:0});
      expect(await tree(a.archive)).toEqual(evidence);
      // A cached result must not acquire source verification authority.
      await writeFile(path.join(a.archive,recordPath("conversation-1")),"damaged");
      expect(search("--query","needle","--snapshot",a.id).verification).toBe("indexed_not_reverified");
      run(1,"index-message",index,a.id,"conversation-1","user-1");
      run(1,"index-verify",index);
    } finally {await rm(root,{recursive:true,force:true});}
  },60000);
  it("rolls back a snapshot after inserting earlier observations when catalog provenance disagrees",async()=>{
    const root=await mkdtemp(path.join(tmpdir(),"chatarchive-indexed-rollback-"));
    try {
      const a=await snapshot(root,"a",[conversationDetail({id:"first"}),conversationDetail({id:"second"})]);
      const catalog=path.join(root,"catalog"),index=path.join(root,"index");
      run(0,"catalog-init",catalog);run(0,"catalog-register",catalog,a.archive,"--scope","personal");
      run(0,"index-init",index);
      const db=new DatabaseSync(path.join(catalog,"catalog.sqlite"));
      // The first source record is valid; the later mismatched record forces rollback
      // after writes to both relational and FTS tables.
      db.prepare("UPDATE observations SET revision=? WHERE conversationId=?").run("0".repeat(64),"second");
      db.close();
      run(1,"index-sync",index,catalog);
      expect(run(2,"index-status",index)).toMatchObject({snapshots:0,observations:0,messages:0,generation:0});
      const derived=new DatabaseSync(path.join(index,"search.sqlite"),{readOnly:true});
      expect(derived.prepare("SELECT count(*) AS n FROM message_fts WHERE message_fts MATCH ?").get("synthetic")?.n).toBe(0);
      derived.close();
      expect(run(0,"verify",a.archive).counts.valid).toBe(2);
    } finally {await rm(root,{recursive:true,force:true});}
  },60000);
  it("keeps partial status, rolls back a refused snapshot, and detects derived corruption",async()=>{
    const root=await mkdtemp(path.join(tmpdir(),"chatarchive-indexed-partial-"));
    try {
      const a=await snapshot(root,"a",[conversationDetail(),{id:"invalid",mapping:[]}],2);
      const catalog=path.join(root,"catalog"),index=path.join(root,"index");
      run(0,"catalog-init",catalog);run(2,"catalog-register",catalog,a.archive,"--scope","personal");
      run(0,"index-init",index);
      expect(run(2,"index-sync",index,catalog)).toMatchObject({added:1,partial:true});
      expect(run(2,"index-verify",index)).toMatchObject({observations:1,messages:2,partial:true});
      expect(run(2,"index-search",index,"--query","synthetic").count).toBe(2);
      const db=new DatabaseSync(path.join(index,"search.sqlite"));
      db.exec("UPDATE messages SET body='corrupt derived text' WHERE role='user'");db.close();
      run(1,"index-verify",index);
      const rebuilt=path.join(root,"rebuilt");run(0,"index-init",rebuilt);run(2,"index-sync",rebuilt,catalog);
      expect(run(2,"index-verify",rebuilt).messages).toBe(2);
      await writeFile(path.join(a.archive,recordPath("conversation-1")),"damaged");
      const refused=path.join(root,"refused");run(0,"index-init",refused);
      run(1,"index-sync",refused,catalog);
      expect(run(2,"index-status",refused)).toMatchObject({snapshots:0,observations:0,messages:0,generation:0});
    } finally {await rm(root,{recursive:true,force:true});}
  },60000);
});
