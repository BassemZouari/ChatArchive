import { execFileSync, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { zipSync, strToU8 } from "fflate";
import { conversationDetail } from "../fixtures/chatgpt";

const cli=path.resolve("dist/offline/cli.mjs");
beforeAll(()=>execFileSync(process.execPath,["scripts/build-offline.mjs"]));
function run(code:number,...args:string[]) {
  const result=spawnSync(process.execPath,[cli,...args],{encoding:"utf8",maxBuffer:16*1024*1024});
  expect(result.status,result.stderr).toBe(code);
  if(code===1) { expect(result.stdout).toBe(""); return result.stderr; }
  return JSON.parse(result.stdout);
}
async function fixture(fn:(root:string,cat:string,idx:string)=>Promise<void>) {
  const root=await mkdtemp(path.join(tmpdir(),"chatarchive-ingest-"));
  try {
    const cat=path.join(root,"catalog"),idx=path.join(root,"index");
    run(0,"catalog-init",cat);run(0,"index-init",idx);
    await fn(root,cat,idx);
  } finally {await rm(root,{recursive:true,force:true});}
}
function ingest(code:number,src:string,dest:string,cat:string,idx:string,scope="synthetic",format="official"){
  return run(code,"ingest-export",src,dest,"--format",format,"--catalog",cat,"--index",idx,"--scope",scope);
}
async function source(root:string,name:string,data:unknown) {
  const p=path.join(root,name+".zip");
  await writeFile(p,zipSync({"conversations.json":strToU8(JSON.stringify(data)),"index.html":strToU8("<!doctype html><title>Synthetic export viewer</title>"),"other.csv":strToU8("synthetic,data")}));
  return p;
}
async function tree(root:string) {
  const result=new Map<string,string>();
  for(const entry of await readdir(root,{recursive:true,withFileTypes:true})) if(entry.isFile()){
    const file=path.join(entry.parentPath,entry.name);result.set(path.relative(root,file),(await readFile(file)).toString("base64"));
  }
  return result;
}
describe("explicit local export ingestion",()=>{
  it("imports, registers and indexes an official export, then repeats without altering evidence or generation",async()=>fixture(async(root,cat,idx)=>{
    const src=await source(root,"export",[conversationDetail({title:"Ingestion needle"})]),dest=path.join(root,"snapshot");
    const bytes=await readFile(src);
    const first=ingest(0,src,dest,cat,idx);
    expect(first).toMatchObject({scope:"synthetic",format:"official",accountCompleteness:"unknown",sourceStatus:"source_reconciled",counts:{valid:1},importUnchanged:false,registrationUnchanged:false,observations:1,index:{added:1,generation:1,partial:false}});
    expect(await readdir(path.join(dest,"source"))).toEqual(["conversations.json"]);
    const original=await tree(dest);
    const again=ingest(0,src,dest,cat,idx);
    expect(again).toMatchObject({snapshotId:first.snapshotId,importUnchanged:true,registrationUnchanged:true,index:{added:0,generation:1}});
    expect(await tree(dest)).toEqual(original);expect(await readFile(src)).toEqual(bytes);
    expect(run(0,"index-search",idx,"--query","ingestion needle","--unit","conversations","--scope","synthetic")).toMatchObject({count:1,generation:1});
    expect(run(0,"index-verify",idx)).toMatchObject({observations:1,messages:2,pendingSnapshots:0});
    await writeFile(src,zipSync({"conversations.json":strToU8(JSON.stringify([conversationDetail({title:"Different revision"})]))}));
    ingest(1,src,dest,cat,idx);
    expect(await tree(dest)).toEqual(original);
    expect(run(0,"index-status",idx)).toMatchObject({generation:1,observations:1});
  }),30000);
  it("preserves partial pionxzh evidence, registers only validated observations and resumes a previously registered snapshot",async()=>fixture(async(root,cat,idx)=>{
    const src=path.join(root,"supplied.json"),dest=path.join(root,"partial");
    await writeFile(src,JSON.stringify([conversationDetail(),null]));
    run(2,"import-pionxzh",src,dest);run(2,"catalog-register",cat,dest,"--scope","synthetic");
    const before=await tree(dest);
    const result=ingest(2,src,dest,cat,idx,"synthetic","pionxzh");
    expect(result).toMatchObject({format:"pionxzh",sourceStatus:"partial",accountCompleteness:"unknown",counts:{valid:1,unsupported:1},observations:1,importUnchanged:true,registrationUnchanged:true,index:{added:1,generation:1,partial:true}});
    expect(await tree(dest)).toEqual(before);
    expect(run(2,"index-status",idx)).toMatchObject({observations:1,pendingSnapshots:0,partial:true});
    expect(ingest(2,src,dest,cat,idx,"synthetic","pionxzh").index).toMatchObject({added:0,generation:1});
  }),30000);
  it("refuses conflicting scope, unrelated pending registration, and index binding before creating a new snapshot",async()=>fixture(async(root,cat,idx)=>{
    const src=await source(root,"export",[conversationDetail()]),dest=path.join(root,"snapshot");
    const pending=path.join(root,"pending");
    run(0,"import",src,pending);run(0,"catalog-register",cat,pending,"--scope","synthetic");
    const prior=await tree(cat),oldIdx=await tree(idx);
    expect(ingest(1,src,dest,cat,idx)).toContain("Unrelated pending registration; synchronize explicitly first");
    expect(ingest(1,src,dest,cat,idx,"different")).toContain("Ingestion requires a dedicated single-scope catalog");
    expect(await tree(cat)).toEqual(prior);expect(await tree(idx)).toEqual(oldIdx);
    expect(await readdir(root)).not.toContain("snapshot");
    run(0,"index-sync",idx,cat);
    const other=path.join(root,"other-catalog");run(0,"catalog-init",other);
    expect(ingest(1,src,dest,other,idx)).toContain("Index bound to another catalog or invalid binding");
    expect(await readdir(root)).not.toContain("snapshot");
    expect(ingest(1,src,path.join(pending,"nested"),cat,idx)).toContain("Keep destination outside other evidence and databases");
    expect(await readdir(pending)).not.toContain("nested");
    expect(ingest(1,src,dest,cat,idx,"different")).toContain("Ingestion requires a dedicated single-scope catalog");
    expect(await readdir(root)).not.toContain("snapshot");
    const parent=path.join(root,"parent"),alias=path.join(root,"alias");
    await mkdir(parent);await symlink(parent,alias,process.platform==="win32"?"junction":"dir");
    expect(ingest(1,src,path.join(alias,"snapshot"),cat,idx)).not.toContain("Ingestion: importing");
    expect(await readdir(parent)).toEqual([]);
    const unregistered=path.join(root,"unregistered");
    const fresh=await source(root,"unregistered-source",[conversationDetail({title:"Other supplied export"})]);
    run(0,"import",fresh,unregistered);
    const evidence=await tree(unregistered);
    // This is not a registered location, so only the ancestor-marker guard
    // can refuse it before the later import/register stages.
    expect(ingest(1,src,path.join(unregistered,"nested"),cat,idx)).toContain("Keep destination outside other evidence and databases");
    const link=path.join(root,"destination-link");
    await symlink(unregistered,link,process.platform==="win32"?"junction":"dir");
    expect(ingest(1,src,link,cat,idx)).not.toContain("Ingestion: importing");
    expect(await tree(unregistered)).toEqual(evidence);
    expect(await readdir(parent)).toEqual([]);
  }),30000);
  it("preserves an unregistered copy if its exact identity is already registered elsewhere",async()=>fixture(async(root,cat,idx)=>{
    const src=await source(root,"export",[conversationDetail()]),dest=path.join(root,"snapshot");
    const result=ingest(0,src,dest,cat,idx);
    const copy=path.join(root,"duplicate");
    const original=await tree(dest);
    const prior=await tree(cat),oldIdx=await tree(idx);
    expect(ingest(1,src,copy,cat,idx)).toContain("Snapshot identity already registered at another location");
    expect(run(0,"verify",copy).counts.valid).toBe(1);
    expect(await tree(copy)).toEqual(original);expect(await tree(dest)).toEqual(original);
    expect(await tree(cat)).toEqual(prior);expect(await tree(idx)).toEqual(oldIdx);
    expect(ingest(0,src,dest,cat,idx)).toMatchObject({snapshotId:result.snapshotId,importUnchanged:true,registrationUnchanged:true,index:{added:0,generation:1}});
  }),30000);
  it("preserves a completed snapshot and its pending registration when index synchronization fails transactionally",async()=>fixture(async(root,cat,idx)=>{
    const src=await source(root,"export",[conversationDetail()]),dest=path.join(root,"snapshot");
    ingest(0,src,dest,cat,idx);
    // Deterministically refuse insertion of the new snapshot, regardless of hash order.
    const db=new DatabaseSync(path.join(idx,"search.sqlite"));
    try { db.exec("CREATE TRIGGER synthetic_refusal BEFORE INSERT ON snapshots BEGIN SELECT RAISE(ABORT, 'synthetic index failure'); END"); } finally {db.close();}
    const next=await source(root,"next",[conversationDetail({id:"next"})]),nextDest=path.join(root,"next-snapshot");
    ingest(1,next,nextDest,cat,idx);
    expect(run(0,"verify",nextDest).counts.valid).toBe(1);
    expect(run(0,"catalog-list",cat).snapshots).toHaveLength(2);
    expect(run(2,"index-status",idx).pendingSnapshots).toBe(1);
    const repair=new DatabaseSync(path.join(idx,"search.sqlite"));
    try { repair.exec("DROP TRIGGER synthetic_refusal"); } finally {repair.close();}
    const before=await tree(nextDest);
    expect(ingest(0,next,nextDest,cat,idx)).toMatchObject({importUnchanged:true,registrationUnchanged:true,index:{added:1,generation:2}});
    expect(await tree(nextDest)).toEqual(before);
    expect(run(0,"index-verify",idx)).toMatchObject({observations:2,pendingSnapshots:0});
  }),30000);
});
