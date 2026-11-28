import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { unzipSync, zipSync, strToU8 } from "fflate";

const build = () => execFileSync(process.execPath,["scripts/package-offline.mjs"],{encoding:"utf8"});
const first = build(), second = build();
assert.equal(first,second,"Offline package not reproducible");
const match = /ChatArchive-([a-z0-9.-]+)-offline\.zip SHA-256 ([a-f0-9]{64})/.exec(first);
assert.ok(match,"Missing package hash");
const name = "ChatArchive-"+match[1]+"-offline.zip";
const bytes = await readFile(path.join("dist/releases",name));
assert.equal(createHash("sha256").update(bytes).digest("hex"),match[2]);
const root = await mkdtemp(path.join(tmpdir(),"chatarchive-package-fixture-"));
try {
  const install=path.join(root,"application space");
  await mkdir(install);
  const files=unzipSync(bytes);
  for(const [relative,content] of Object.entries(files)){
    assert.ok(!relative.startsWith("/") && !relative.split("/").some(part=>!part||part===".."||part==="."));
    const target=path.join(install,relative);
    await mkdir(path.dirname(target),{recursive:true});
    await writeFile(target,content,{flag:"wx"});
  }
  assert.ok(files["LICENSE"] && files["THIRD_PARTY_NOTICES.txt"] && files["RELEASE_NOTES.md"] && files["SECURITY.md"]);
  assert.ok(!Object.keys(files).some(name=>name.startsWith("dist/extension/")));
  const cli=path.join(install,"dist/offline/cli.mjs");
  const run=(...args)=> {
    const result=spawnSync(process.execPath,[cli,...args],{cwd:root,encoding:"utf8",env:{...process.env,NODE_PATH:""}});
    assert.equal(result.status,0,result.stderr);
    return result.stdout;
  };
  assert.equal(run("--version").trim(),match[1]);
  const launcher=process.platform==="win32"
    ? execFileSync("cmd.exe",["/d","/c","chatarchive.cmd","--version"],{cwd:install,encoding:"utf8"})
    : execFileSync("sh",["chatarchive.sh","--version"],{cwd:install,encoding:"utf8"});
  assert.equal(launcher.trim(),match[1]);
  const source=path.join(root,"synthetic.zip"), archive=path.join(root,"archive");
  const record={id:"package-fixture",title:"Portable synthetic",create_time:1700000000,update_time:1700000001,current_node:"root",mapping:{root:{id:"root",parent:null,children:[],message:{id:"message-fixture",author:{role:"user"},create_time:1700000000,content:{content_type:"text",parts:["portable fixture text"]}}}}};
  await writeFile(source,zipSync({"conversations.json":strToU8(JSON.stringify([record]))}));
  assert.equal(JSON.parse(run("import",source,archive)).counts.valid,1);
  assert.equal(JSON.parse(run("verify",archive)).counts.valid,1);
  assert.equal(JSON.parse(run("search",archive,"--query","fixture text")).count,1);
  const output=path.join(root,"output.json");
  assert.equal(JSON.parse(run("export",archive,"--output",output)).count,1);
  assert.equal(JSON.parse(await readFile(output,"utf8")).rows[0].messageId,"message-fixture");
  assert.equal(JSON.parse(run("import",source,archive)).unchanged,true);
  const data=path.join(root,"data");await mkdir(data);
  const catalog=path.join(data,"catalog"),index=path.join(data,"index");
  run("catalog-init",catalog);run("catalog-register",catalog,archive,"--scope","package");
  run("index-init",index);run("index-sync",index,catalog);
  const client=new Client({name:"portable-package-smoke",version:"1.0.0"});
  const transport=new StdioClientTransport({command:process.execPath,args:[path.join(install,"dist/offline/mcp.mjs"),"--index",index,"--catalog",catalog,"--scope","package"],cwd:root,stderr:"pipe"});
  let stderr="";transport.stderr?.on("data",chunk=>{stderr+=String(chunk);});
  try {
    await client.connect(transport);
    assert.equal((await client.listTools()).tools.length,6);
    const result=await client.callTool({name:"search_messages",arguments:{query:"fixture text"}});
    assert.ok(!result.isError);assert.equal(result.structuredContent.count,1);
    const hit=result.structuredContent.rows[0];
    const retrieved=await client.callTool({name:"get_message",arguments:{snapshot:hit.snapshotId,conversation:hit.conversationId,revision:hit.revision,node:hit.nodeId}});
    assert.ok(!retrieved.isError);assert.equal(retrieved.structuredContent.verification,"snapshot_reverified");
    assert.equal(retrieved.structuredContent.anchor.text,"portable fixture text");
    assert.equal(stderr,"");
  } finally {await client.close();}
  assert.ok(files["node_modules/@modelcontextprotocol/server/LICENSE"]&&files["node_modules/@modelcontextprotocol/core/LICENSE"]&&files["node_modules/zod/LICENSE"]);

  assert.ok(files["dist/offline/mcp-http.mjs"]&&files["node_modules/jose/LICENSE.md"]);
  const http=spawnSync(process.execPath,[path.join(install,"dist/offline/mcp-http.mjs")],{cwd:root,encoding:"utf8",env:{...process.env,NODE_PATH:""}});
  assert.equal(http.status,1);
  assert.equal(http.stdout,"");
  assert.match(http.stderr,/authenticated startup refused/);
  console.log("Portable offline package passed: "+match[2]);
} finally { await rm(root,{recursive:true,force:true}); }
