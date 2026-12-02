import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { zipSync } from "fflate";

await import("./build-offline.mjs");
const version = execFileSync(process.execPath, ["dist/offline/cli.mjs", "--version"], {encoding:"utf8"}).trim();
if (!/^\d+\.\d+\.\d+(?:-[a-z0-9.]+)?$/.test(version)) throw Error("Invalid offline version");
const lock = JSON.parse(await readFile("package-lock.json","utf8"));
const files = Object.create(null);
async function add(name, source = name) {
  files[name] = new Uint8Array(await readFile(source));
}
async function addDirectory(root) {
  for (const entry of (await readdir(root,{withFileTypes:true})).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)) {
    const name = root+"/"+entry.name;
    if (entry.isDirectory()) await addDirectory(name);
    else if (entry.isFile()) await add(name);
    else throw Error("Unexpected dependency file type");
  }
}
await add("dist/offline/cli.mjs");
await add("dist/offline/mcp.mjs");
await add("LICENSE");
await add("README.md","docs/OFFLINE_CLI.md");
await add("OFFLINE_IMPORT.md","docs/OFFLINE_IMPORT.md");
await add("LOCAL_ACCESS.md","docs/LOCAL_ACCESS.md");
await add("RELEASE_NOTES.md","docs/OFFLINE_RELEASE_NOTES.md");
await add("SECURITY.md");
const dependencies = ["jsonc-parser","pend","yauzl","@modelcontextprotocol/server","@modelcontextprotocol/core","zod"];
const notices = [];
for (const name of dependencies) {
  const root = "node_modules/"+name;
  const metadata = JSON.parse(await readFile(root+"/package.json","utf8"));
  if (metadata.version !== lock.packages[root]?.version || metadata.license !== (name.startsWith("@modelcontextprotocol/") ? "Apache-2.0" : "MIT"))
    throw Error("Unexpected runtime dependency version or license");
  if (Object.keys(metadata.dependencies ?? {}).some(dep=>!dependencies.includes(dep))) throw Error("Missing runtime dependency");
  await addDirectory(root);
  if (!Object.keys(files).some(file=>file.startsWith(root+"/") && /\/license(?:\.md)?$/i.test(file)))
    throw Error("Missing dependency license");
  notices.push(name+" "+metadata.version+" ("+metadata.license+"); license in "+root);
}
files["THIRD_PARTY_NOTICES.txt"] = new TextEncoder().encode("ChatArchive retains original MIT authorship. Bundled runtime dependencies:\n"+notices.join("\n")+"\n");
files["chatarchive.cmd"] = new TextEncoder().encode('@echo off\r\nnode "%~dp0dist\\offline\\cli.mjs" %*\r\nexit /b %errorlevel%\r\n');
// Invoke through sh (no executable mode required by ZIP extractors).
files["chatarchive.sh"] = new TextEncoder().encode('#!/bin/sh\nexec node "$(dirname "$0")/dist/offline/cli.mjs" "$@"\n');
const sorted = Object.fromEntries(Object.keys(files).sort().map(key=>[key,files[key]]));
const bytes = zipSync(sorted,{level:9,mtime:new Date(1980,0,2,0,0,0)});
const root = "dist/releases";
await mkdir(root,{recursive:true});
const name = "ChatArchive-"+version+"-offline.zip";
await writeFile(path.join(root,name),bytes);
const hash = createHash("sha256").update(bytes).digest("hex");
await writeFile(path.join(root,name+".sha256"),hash+"  "+name+"\n");
console.log(name+" SHA-256 "+hash);
