// Dedicated loopback fixture, fresh browser context, no real provider traffic.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { build } from "esbuild";
import { chromium } from "playwright";
const bundle=await build({entryPoints:["scripts/controlled-acquisition.ts"],bundle:true,platform:"browser",format:"esm",target:"es2022",write:false});
const html='<!doctype html><meta charset="utf-8"><title>ChatArchive controlled fixture</title><h1>Synthetic acquisition acceptance only</h1><button id="minimal">Minimal graph</button><button id="acquire">Acquire fixtures</button><button id="update">Update fixture</button><button id="verify">Verify and search</button><pre id="status"></pre><script type="module" src="/fixture.js"></script>';
const server=createServer((req,res)=>{
  res.setHeader("Content-Security-Policy","default-src 'none'; script-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'");
  if(req.url==="/"){res.setHeader("Content-Type","text/html; charset=utf-8");res.end(html);}
  else if(req.url==="/fixture.js"){res.setHeader("Content-Type","text/javascript; charset=utf-8");res.end(bundle.outputFiles[0].contents);}
  else {res.writeHead(404);res.end();}
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
let browser;
let outputRoot;
let accepted=false;
const keep=process.argv.slice(2).includes("--keep");
try {
  const origin="http://127.0.0.1:"+server.address().port;
  browser=await chromium.launch({headless:true,...(process.env.CHATGPT_EXPORTER_CHROME?{executablePath:process.env.CHATGPT_EXPORTER_CHROME}:{})});
  const context=await browser.newContext({serviceWorkers:"block"});
  await context.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const page=await context.newPage();
  page.on("pageerror",error=>console.error("Fixture page error:",error.message));
  await page.goto(origin);
  const status=page.locator("#status");
  await page.locator('#status[data-state="ready"]').waitFor({state:"attached"});
  async function action(id){
    await page.locator("#"+id).click();
    await page.waitForFunction(()=>["success","failure"].includes(document.querySelector("#status").dataset.state));
    assert.equal(await status.getAttribute("data-state"),"success",await status.textContent());
    return JSON.parse(await status.textContent());
  }
  assert.equal((await action("minimal")).graphCount,1);
  const first=await action("acquire");
  assert.equal(first.inventoryCount,3);assert.equal(first.projects,2);
  assert(first.revisions.every(r=>!r.unchanged));
  const repeat=await action("acquire");
  assert(repeat.revisions.every(r=>r.unchanged));
  assert.deepEqual(repeat.revisions.map(r=>r.revision),first.revisions.map(r=>r.revision));
  const updated=await action("update");
  assert.equal(updated.interrupted,true);
  assert.equal(updated.resumed.unchanged,false);
  assert.equal(updated.revisions[0].unchanged,true);
  assert.equal(updated.revisions[1].unchanged,true);
  await page.reload();
  await page.locator('#status[data-state="ready"]').waitFor({state:"attached"});
  const report=await action("verify");
  assert.equal(report.graphCount,1);
  assert.equal(report.histories.length,3);
  assert.equal(report.account,"unknown");
  assert(report.histories.every(r=>r.coverage.branches==="unknown"));
  // Export this fixed synthetic OPFS tree to a newly created private temp
  // directory, then exercise the real offline application against its evidence.
  outputRoot=await mkdtemp(path.join(tmpdir(),"chatarchive-controlled-"));
  const source=path.join(outputRoot,"fixture-source");
  const migrated=path.join(outputRoot,"verified-snapshot");
  await mkdir(source);
  for(const entry of report.entries){
    assert(/^[A-Za-z0-9._~/-]+$/.test(entry.path)&&entry.path.split("/").every(s=>s&&s!=="."&&s!==".."));
    const numbers=await page.evaluate(async(relative)=>{
      const parts=relative.split("/");
      let directory=await navigator.storage.getDirectory();
      for(const segment of parts.slice(0,-1))directory=await directory.getDirectoryHandle(segment);
      const file=await (await directory.getFileHandle(parts.at(-1))).getFile();
      return Array.from(new Uint8Array(await file.arrayBuffer()));
    },entry.path);
    const data=Buffer.from(numbers);
    assert.equal(data.length,entry.bytes);
    assert.equal(createHash("sha256").update(data).digest("hex"),entry.sha256);
    const filename=path.join(source,...entry.path.split("/"));
    await mkdir(path.dirname(filename),{recursive:true});
    await writeFile(filename,data,{flag:"wx"});
  }
  await import("./build-offline.mjs");
  const cli=path.resolve("dist/offline/cli.mjs");
  const run=(expected,...args)=>{
    const result=spawnSync(process.execPath,[cli,...args],{cwd:outputRoot,encoding:"utf8",maxBuffer:16*1024*1024,timeout:60000});
    assert.equal(result.status,expected,result.stderr);
    return JSON.parse(result.stdout);
  };
  const plan=run(2,"plan-legacy",source);
  assert.equal(plan.validated,1);
  assert.equal(plan.unresolved,2);
  run(2,"migrate-legacy",source,migrated,plan.planId);
  run(2,"verify-legacy",migrated);
  assert.equal(run(2,"search",migrated,"--query","Synthetic response").count,1);
  const search=run(0,"search-ordered",migrated,"--query","Fixture");
  assert.equal(search.count,3);
  assert.equal(search.verifiedRevisions,3);
  assert.equal(search.graphStatus,"partial");
  assert.equal(search.orderedStatus,"source_reconciled");
  const updatedSearch=run(0,"search-ordered",migrated,"--query","updated result");
  assert.equal(updatedSearch.count,1);
  const row=updatedSearch.rows[0];
  const inspected=run(0,"inspect-ordered",migrated,row.conversationId,row.revision);
  assert.equal(inspected.rows[0].history.messages.length,3);
  assert.equal(inspected.rows[0].sourceTitle,"Fixture ordered-one");
  assert.deepEqual(inspected.rows[0].history.messages.map(m=>m.id),["m1","m2","m3"]);
  assert.equal(inspected.rows[0].history.messages[1].observations.length,2);
  assert.equal(inspected.rows[0].history.messages[0].created.originalJson,"1700000000.123456789");
  assert(inspected.rows[0].listing.memberships.some(m=>m.projectId==="project-1"));
  assert.equal(run(1,"inspect-ordered",migrated,row.conversationId,"0".repeat(64)).count,0);
  assert.equal(run(0,"search-ordered",migrated,"--query","unmatched fixture text").count,0);
  const prior=run(0,"search-ordered",migrated,"--query","original result");
  assert.equal(prior.count,2);
  // A changed content-addressed file must fail closed, not return stale search.
  const manifest=JSON.parse(await readFile(path.join(migrated,"migration.json"),"utf8"));
  const evidence=manifest.files.find(file=>file.path.includes("/pages/")&&file.path.startsWith("ordered-histories/"));
  assert(evidence);
  const evidencePath=path.join(migrated,"evidence",evidence.sha256);
  const original=await readFile(evidencePath);
  try{
    await writeFile(evidencePath,"corrupted synthetic evidence");
    const damaged=spawnSync(process.execPath,[cli,"search-ordered",migrated,"--query","Fixture"],{encoding:"utf8",timeout:60000});
    assert.equal(damaged.status,1);
    assert.equal(damaged.stdout,"");
  }finally{await writeFile(evidencePath,original);}
  run(2,"verify-legacy",migrated);
  for(const entry of report.entries){
    const data=await readFile(path.join(source,...entry.path.split("/")));
    assert.equal(createHash("sha256").update(data).digest("hex"),entry.sha256);
  }
  accepted=true;
  console.log(JSON.stringify({fixture:"loopback-only, actual Chromium OPFS",inventory:3,projects:2,verifiedGraphs:report.graphCount,verifiedOrderedRevisions:report.histories.length,orderedMessages:report.histories.reduce((n,r)=>n+r.messageCount,0),evidenceFiles:report.entries.length,repeatIdempotent:true,reopened:true,alternativeBranchPreserved:true,interruptionRecovered:true,offlineGraphSearch:true,offlineOrderedSearch:true,corruptEvidenceRejected:true},null,2));
}finally{
  if(outputRoot && (!keep || !accepted))await rm(outputRoot,{recursive:true,force:true});
  else if(outputRoot)console.log("Retained synthetic evidence: "+outputRoot);
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
}
