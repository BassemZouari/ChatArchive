import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { checkOutsideRepo, externalDirectory } from "./legacy-evidence";
import { importOfficial, importPionxzh } from "./importer";
import { checkSeparate, openCatalog, registerSnapshot, snapshots } from "./catalog";
import { meta, openIndex, syncIndex } from "./indexed";

type Request = {source:string; destination:string; catalog:string; index:string; scope:string; format:"official"|"pionxzh"};
const scopeName = /^[A-Za-z0-9_-]{1,64}$/;

async function absent(filename:string):Promise<boolean> {
  try { await lstat(filename); return false; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
}

/** Local, explicitly selected export handoff. No provider transport or new storage.
 * Single trusted writer; stages commit independently using existing transactions.
 */
export async function ingestExport(r:Request) {
  if (!scopeName.test(r.scope) || !["official","pionxzh"].includes(r.format))
    throw new Error("Explicit source format and scope required");
  const sourceInfo = await lstat(r.source);
  if (sourceInfo.isSymbolicLink() || !(sourceInfo.isFile() || sourceInfo.isDirectory()))
    throw new Error("Unsafe ingestion source");
  const source = await realpath(r.source);
  await checkOutsideRepo(source);
  const target = path.resolve(r.destination);
  const parentPath = path.dirname(target);
  const parentInfo = await lstat(parentPath);
  if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink())
    throw new Error("Unsafe ingestion destination parent");
  // The actual destination must not overlap the installation. Its parent
  // may legitimately contain both a portable installation and a sibling archive.
  const parent = await realpath(parentPath);
  const destination = path.join(parent,path.basename(target));
  await checkOutsideRepo(destination);
  if (!(await absent(destination)) && await externalDirectory(destination) !== destination)
    throw new Error("Destination alias refused");
  // Do not create a snapshot inside any existing archive or database directory,
  // even when that directory is not registered in the selected catalog.
  for (let p = parent;; p = path.dirname(p)) {
    for (const marker of ["archive.json","migration.json","catalog.sqlite","search.sqlite"])
      if (!(await absent(path.join(p,marker)))) throw new Error("Keep destination outside other evidence and databases");
    if (p === path.dirname(p)) break;
  }
  const catalog = await openCatalog(r.catalog);
  let index:Awaited<ReturnType<typeof openIndex>>|undefined;
  try {
    index = await openIndex(r.index);
    const paths = [source,destination,catalog.root,index.root];
    for (let i=0;i<paths.length;i++) for (let j=i+1;j<paths.length;j++)
      checkSeparate(paths[i]!,paths[j]!);
    const all = snapshots(catalog.db), indexed = snapshots(index.db), binding = meta(index.db).catalog;
    if ((binding !== null && binding !== catalog.root) || (binding === null && indexed.length))
      throw new Error("Index bound to another catalog or invalid binding");
    // This convenience workflow is deliberately single-scope. Use the existing
    // individual commands for intentionally mixed catalogs or unrelated pending work.
    if (all.some(s=>s.scope !== r.scope)) throw new Error("Ingestion requires a dedicated single-scope catalog");
    if (indexed.some(s=>!all.some(c=>JSON.stringify(s)===JSON.stringify(c))))
      throw new Error("Catalog registration changed; rebuild separately");
    for (const s of all) {
      checkSeparate(source,s.location);
      if (s.location !== destination) checkSeparate(destination,s.location);
      checkSeparate(catalog.root,s.location);
      checkSeparate(index.root,s.location);
      if (!indexed.some(i=>i.id===s.id) && s.location !== destination)
        throw new Error("Unrelated pending registration; synchronize explicitly first");
    }
  } finally { index?.db.close();catalog.db.close(); }

  console.error("Ingestion: importing supplied export...");
  const imported = await (r.format==="official"?importOfficial:importPionxzh)(source,destination);
  console.error("Ingestion: registering verified snapshot...");
  const writable = await openCatalog(r.catalog,false);
  let registration:Awaited<ReturnType<typeof registerSnapshot>>;
  try { registration = await registerSnapshot(writable.root,writable.db,destination,r.scope); }
  finally { writable.db.close(); }
  if (registration.snapshot.id !== imported.manifest.snapshotId)
    throw new Error("Imported snapshot identity mismatch");
  console.error("Ingestion: synchronizing index...");
  const sync = await syncIndex(r.index,r.catalog);
  return {
    snapshotId:imported.manifest.snapshotId, scope:r.scope, format:r.format,
    sourceStatus:imported.manifest.conversationStatus, accountCompleteness:"unknown" as const,
    counts:imported.manifest.counts, importUnchanged:imported.unchanged,
    registrationUnchanged:registration.unchanged, observations:registration.observations,
    index:sync,
  };
}

export async function runIngest(args:string[]):Promise<number> {
  const [source,destination,formatFlag,format,catalogFlag,catalog,indexFlag,index,scopeFlag,scope,...rest]=args;
  if (!source || !destination || formatFlag!=="--format" || (format!=="official" && format!=="pionxzh") ||
      catalogFlag!=="--catalog" || !catalog || indexFlag!=="--index" || !index ||
      scopeFlag!=="--scope" || !scope || rest.length)
    throw new Error("Invalid ingest-export arguments");
  const result=await ingestExport({source,destination,format,catalog,index,scope});
  console.log(JSON.stringify(result,null,2));
  return result.sourceStatus==="partial" || result.index.partial ? 2 : 0;
}
