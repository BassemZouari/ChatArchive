import { execFileSync, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { conversationDetail } from "../fixtures/chatgpt";
import { recordPath, importOfficial, verifyOfficial } from "../../src/offline/importer";
import { openArchive } from "../../src/offline/query";
import { openCatalog, registerSnapshot } from "../../src/offline/catalog";
import { mixedLegacySource, mixedLegacyManifest, mixedLegacyProjection } from "../fixtures/official-colon-root-mixed-legacy";

const cli = path.resolve("dist/offline/cli.mjs");
beforeAll(() => { execFileSync(process.execPath, ["scripts/build-offline.mjs"]); });
function run(code: number, ...args: string[]) {
  const result = spawnSync(process.execPath, [cli,...args], {encoding:"utf8",maxBuffer:16*1024*1024});
  expect(result.status, result.stderr).toBe(code);
  return code !== 1 && result.stdout ? JSON.parse(result.stdout) : undefined;
}
async function snapshot(root: string, label: string, rows: unknown[], kind = "pionxzh", exit = 0) {
  const input = path.join(root,label+"-input");
  await mkdir(input);
  await writeFile(path.join(input,kind === "official" ? "conversations.json" : label+".json"),JSON.stringify(rows));
  const archive = path.join(root,label+"-snapshot");
  run(exit,kind === "official" ? "import" : "import-pionxzh",input,archive);
  const manifest = JSON.parse(await readFile(path.join(archive,"archive.json"),"utf8"));
  return {archive,id:manifest.snapshotId as string,record:manifest.records[0].recordSha256 as string};
}
describe("unified catalog",()=>{
  it("preserves a mixed historical snapshot and separates repaired catalog observations",async()=>{
    const root=await mkdtemp(path.join(tmpdir(),"chatarchive-catalog-colon-root-"));
    try {
      const legacy=path.join(root,"legacy");
      const input=path.join(root,"input");
      const fresh=path.join(root,"fresh");
      await mkdir(path.join(legacy,"source"),{recursive:true});
      await mkdir(path.join(legacy,"records"));
      await mkdir(input);
      const manifest=JSON.parse(mixedLegacyManifest);
      const ordinaryPath=recordPath("conversation-normal");
      const historicalFiles=[
        ["archive.json",mixedLegacyManifest],
        ["source/conversations.json",mixedLegacySource],
        [ordinaryPath,mixedLegacyProjection],
      ] as const;
      for(const [name,content] of historicalFiles)await writeFile(path.join(legacy,name),content);
      await writeFile(path.join(input,"conversations.json"),mixedLegacySource);
      expect(manifest.counts).toMatchObject({valid:1,invalid:1});
      expect(await verifyOfficial(legacy)).toEqual(manifest);
      expect(await importOfficial(input,legacy)).toEqual({manifest,unchanged:true});
      const old=await openArchive(legacy);
      const oldIds=[];
      for await(const record of old.records())oldIds.push(record.conversation.conversationId);
      expect(oldIds).toEqual(["conversation-normal"]);
      run(1,"inspect",legacy,"conversation-1");

      const result=await importOfficial(input,fresh);
      const repaired=JSON.parse(await readFile(path.join(fresh,"archive.json"),"utf8"));
      expect(repaired).toMatchObject({snapshotId:manifest.snapshotId,projectionRules:"official-colon-null-root-v1",counts:{valid:2,invalid:0}});
      expect(result.unchanged).toBe(false);
      expect(await verifyOfficial(fresh)).toEqual(repaired);
      expect(await importOfficial(input,fresh)).toEqual({manifest:repaired,unchanged:true});
      expect(await readFile(path.join(fresh,"source/conversations.json"),"utf8")).toBe(mixedLegacySource);
      expect(await readFile(path.join(fresh,ordinaryPath),"utf8")).toBe(mixedLegacyProjection);
      const updated=await openArchive(fresh);
      const freshIds=[];
      for await(const record of updated.records()){
        freshIds.push(record.conversation.conversationId);
        if(record.conversation.conversationId==="conversation-1")expect(record.conversation.nodes.some(node=>node.id==="root:synthetic")).toBe(true);
      }
      expect(freshIds.sort()).toEqual(["conversation-1","conversation-normal"]);

      const historicalCatalog=path.join(root,"historical-catalog");
      run(0,"catalog-init",historicalCatalog);
      expect(run(2,"catalog-register",historicalCatalog,legacy,"--scope","personal").observations).toBe(1);
      run(1,"catalog-register",historicalCatalog,fresh,"--scope","personal");
      // The CLI deliberately sanitizes some failures. Assert the actual
      // registration error through the catalog API as well.
      const opened=await openCatalog(historicalCatalog,false);
      try {
        await expect(registerSnapshot(opened.root,opened.db,fresh,"personal")).rejects.toThrow("Catalog registration differs from verified snapshot");
      } finally { opened.db.close(); }
      expect(run(2,"catalog-verify",historicalCatalog).observations).toBe(1);
      run(1,"catalog-inspect",historicalCatalog,manifest.snapshotId,"conversation-1");
      expect(run(2,"catalog-inspect",historicalCatalog,manifest.snapshotId,"conversation-normal","--branch","selected")).toEqual(run(2,"inspect",legacy,"conversation-normal","--branch","selected"));
      const repairedCatalog=path.join(root,"repaired-catalog");
      run(0,"catalog-init",repairedCatalog);
      expect(run(0,"catalog-register",repairedCatalog,fresh,"--scope","personal").observations).toBe(2);
      expect(run(0,"catalog-verify",repairedCatalog).observations).toBe(2);
      expect(run(0,"catalog-inspect",repairedCatalog,manifest.snapshotId,"conversation-1","--branch","selected")).toEqual(run(0,"inspect",fresh,"conversation-1","--branch","selected"));
      for(const [name,content] of historicalFiles)expect(await readFile(path.join(legacy,name),"utf8")).toBe(content);
    } finally { await rm(root,{recursive:true,force:true}); }
  },60000);
  it("registers observations idempotently, separates scopes and revisions, and resolves verified content",async()=>{
    const root=await mkdtemp(path.join(tmpdir(),"chatarchive-catalog-"));
    try {
      const original=conversationDetail({title:"Needle original"});
      const a=await snapshot(root,"one",[original]);
      const b=await snapshot(root,"two",[original]);
      const c=await snapshot(root,"three",[{...original,title:"Needle changed"}],"official");
      const d=await snapshot(root,"four",[{...original,title:"Needle different scope"}]);
      const cat=path.join(root,"catalog");
      const parent=path.join(root,"catalog-parent");
      const alias=path.join(root,"catalog-alias");
      await mkdir(parent);
      await symlink(parent,alias,process.platform === "win32" ? "junction" : "dir");
      run(1,"catalog-init",path.join(alias,"refused"));
      run(1,"catalog-init",path.join(root,"missing-parent","refused"));
      run(0,"catalog-init",cat);
      run(1,"catalog-init",cat);
      run(1,"catalog-init",path.join(a.archive,"nested"));
      expect(run(0,"catalog-register",cat,a.archive,"--scope","personal").unchanged).toBe(false);
      expect(run(0,"catalog-register",cat,a.archive,"--scope","personal").unchanged).toBe(true);
      run(1,"catalog-register",cat,a.archive,"--scope","other");
      run(0,"catalog-register",cat,b.archive,"--scope","personal");
      run(0,"catalog-register",cat,c.archive,"--scope","personal");
      run(0,"catalog-register",cat,d.archive,"--scope","other");
      expect(run(0,"catalog-list",cat)).toMatchObject({verification:"registration_only",snapshots:expect.arrayContaining([expect.objectContaining({id:a.id,scope:"personal"})])});
      const revisions=run(0,"catalog-revisions",cat,"personal","conversation-1");
      expect(revisions.count).toBe(3);
      expect(new Set(revisions.rows.map((x:{revision:string})=>x.revision)).size).toBe(2);
      expect(revisions.rows.filter((x:{revision:string})=>x.revision===a.record)).toHaveLength(2);
      expect(run(0,"catalog-revisions",cat,"other","conversation-1").count).toBe(1);
      expect(run(0,"catalog-verify",cat)).toMatchObject({verification:"verified",snapshots:4,observations:4});
      expect(run(0,"catalog-search",cat,"--query","needle","--limit","2")).toMatchObject({verification:"verified_scan",count:2,matched:4,truncated:true});
      expect(run(0,"catalog-search",cat,"--query","synthetic fixture").matched).toBe(4);
      expect(run(0,"catalog-inspect",cat,a.id,"conversation-1","--branch","selected")).toEqual(run(0,"inspect",a.archive,"conversation-1","--branch","selected"));
      run(1,"catalog-inspect",cat,a.id,"missing");
      expect(run(0,"verify",a.archive).counts.valid).toBe(1);
      // A corrupt derived index must not silently claim verified retrieval.
      const db=new DatabaseSync(path.join(cat,"catalog.sqlite"));
      db.prepare("UPDATE observations SET revision=? WHERE snapshot_id=?").run("0".repeat(64),a.id);
      db.close();
      run(1,"catalog-verify",cat);
      run(1,"catalog-inspect",cat,a.id,"conversation-1");
      run(1,"catalog-register",cat,a.archive,"--scope","personal");
      expect(run(0,"verify",a.archive).counts.valid).toBe(1);
      const rebuilt=path.join(root,"rebuilt");
      run(0,"catalog-init",rebuilt);
      run(0,"catalog-register",rebuilt,a.archive,"--scope","personal");
      expect(run(0,"catalog-verify",rebuilt).observations).toBe(1);
    } finally { await rm(root,{recursive:true,force:true}); }
  },60000);
  it("retains partial scope status and refuses missing or damaged evidence without indexing invalid rows",async()=>{
    const root=await mkdtemp(path.join(tmpdir(),"chatarchive-catalog-partial-"));
    try {
      const a=await snapshot(root,"partial",[conversationDetail(),{id:"unsupported",mapping:[]}],"pionxzh",2);
      const cat=path.join(root,"catalog");
      run(0,"catalog-init",cat);
      run(1,"catalog-register",cat,path.join(root,"missing"),"--scope","personal");
      expect(run(0,"catalog-list",cat).snapshots).toHaveLength(0);
      expect(run(2,"catalog-register",cat,a.archive,"--scope","personal").observations).toBe(1);
      expect(run(2,"catalog-verify",cat).observations).toBe(1);
      expect(run(2,"catalog-search",cat,"--query","synthetic").matched).toBe(1);
      run(1,"catalog-inspect",cat,a.id,"unsupported");
      await writeFile(path.join(a.archive,recordPath("conversation-1")),"damaged");
      run(1,"catalog-verify",cat);
      run(1,"catalog-search",cat,"--query","synthetic");
      expect(run(2,"catalog-list",cat).verification).toBe("registration_only");
    } finally { await rm(root,{recursive:true,force:true}); }
  },60000);
});
