import { lstat } from "node:fs/promises";
import path from "node:path";
import { externalDirectory } from "./legacy-evidence";
import { importOfficial, importPionxzh, validateImportPaths } from "./importer";
import { checkSeparate, openCatalog, registerSnapshot, snapshots } from "./catalog";
import { meta, openIndex, syncIndex } from "./indexed";

type Request = {source:string; destination:string; catalog:string; index:string; scope:string; format:"official"|"pionxzh"};
const scopeName = /^[A-Za-z0-9_-]{1,64}$/;
export class IngestError extends Error {}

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
    throw new IngestError("Explicit source format and scope required");
  const {source,target:destination} = await validateImportPaths(r.source,r.destination);
  const parent=path.dirname(destination);
  if (!(await absent(destination)) && await externalDirectory(destination) !== destination)
    throw new IngestError("Destination alias refused");
  // Do not create a snapshot inside any existing archive or database directory,
  // even when that directory is not registered in the selected catalog.
  for (let p = parent;; p = path.dirname(p)) {
    for (const marker of ["archive.json","migration.json","catalog.sqlite","search.sqlite"])
      if (!(await absent(path.join(p,marker)))) throw new IngestError("Keep destination outside other evidence and databases");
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
      throw new IngestError("Index bound to another catalog or invalid binding");
    // This convenience workflow is deliberately single-scope. Use the existing
    // individual commands for intentionally mixed catalogs or unrelated pending work.
    if (all.some(s=>s.scope !== r.scope)) throw new IngestError("Ingestion requires a dedicated single-scope catalog");
    if (indexed.some(s=>!all.some(c=>JSON.stringify(s)===JSON.stringify(c))))
      throw new IngestError("Catalog registration changed; rebuild separately");
    for (const s of all) {
      checkSeparate(source,s.location);
      if (s.location !== destination) checkSeparate(destination,s.location);
      checkSeparate(catalog.root,s.location);
      checkSeparate(index.root,s.location);
      if (!indexed.some(i=>i.id===s.id) && s.location !== destination)
        throw new IngestError("Unrelated pending registration; synchronize explicitly first");
    }
  } finally { index?.db.close();catalog.db.close(); }

  console.error("Ingestion: importing supplied export...");
  const imported = await (r.format==="official"?importOfficial:importPionxzh)(source,destination);
  console.error("Ingestion: registering verified snapshot...");
  const writable = await openCatalog(r.catalog,false);
  let registration:Awaited<ReturnType<typeof registerSnapshot>>;
  try {
    const registered=snapshots(writable.db).find(s=>s.id===imported.manifest.snapshotId);
    if (registered && registered.location!==destination)
      throw new IngestError("Snapshot identity already registered at another location. Use its registered destination; the newly imported copy is preserved.");
    registration = await registerSnapshot(writable.root,writable.db,destination,r.scope,imported.manifest.snapshotId);
  } finally { writable.db.close(); }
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
    throw new IngestError("Invalid ingest-export arguments");
  const result=await ingestExport({source,destination,format,catalog,index,scope});
  console.log(JSON.stringify(result,null,2));
  return result.sourceStatus==="partial" || result.index.partial ? 2 : 0;
}
