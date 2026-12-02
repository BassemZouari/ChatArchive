import { DatabaseSync } from "node:sqlite";
import { chmod, lstat, mkdir } from "node:fs/promises";
import path from "node:path";
import { checkOutsideRepo, externalDirectory, within } from "./legacy-evidence";
import { conversationView, messageText, openArchive } from "./query";
import { runQuery } from "./commands";
import { LIMITS } from "./source";

const FILE = "catalog.sqlite";
const APPLICATION_ID = 0x43415243;
const SCHEMA_VERSION = 1;
const MAX_SNAPSHOTS = LIMITS.files;
const MAX_OBSERVATIONS = LIMITS.records;
const hash = /^[a-f0-9]{64}$/;
const scopeName = /^[A-Za-z0-9_-]{1,64}$/;

export type Snapshot = { id: string; location: string; scope: string; kind: string; status: string; counts: string };
export type Observation = {
  conversationId: string; revision: string; sourceFile: string; sourceOrdinal: number | null; sourceSha256: string;
};
type Match = ReturnType<typeof conversationView> & { scope: string; revision: string };

const schema = `
CREATE TABLE snapshots (
  id TEXT PRIMARY KEY, location TEXT NOT NULL UNIQUE, scope TEXT NOT NULL,
  kind TEXT NOT NULL, status TEXT NOT NULL, counts TEXT NOT NULL
) STRICT;
CREATE TABLE observations (
  snapshot_id TEXT NOT NULL REFERENCES snapshots(id),
  conversationId TEXT NOT NULL, revision TEXT NOT NULL, sourceFile TEXT NOT NULL,
  sourceOrdinal INTEGER, sourceSha256 TEXT NOT NULL,
  PRIMARY KEY (snapshot_id, conversationId)
) STRICT;
CREATE INDEX observation_identity ON observations(conversationId, revision);
`;

export function connect(filename: string, readOnly: boolean) {
  const db = new DatabaseSync(filename, { readOnly, allowExtension: false, enableForeignKeyConstraints: true, timeout: 5000 });
  db.exec("PRAGMA trusted_schema=OFF");
  return db;
}
export function transaction<T>(db: DatabaseSync, f: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const value = f();
    db.exec("COMMIT");
    return value;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}
async function exists(filename: string) {
  return lstat(filename).then(() => true, error => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  });
}
export async function createCatalogDirectory(input: string) {
  const absolute = path.resolve(input);
  const name = path.basename(absolute);
  if (!name || name === "." || name === "..") throw new Error("Invalid catalog directory");
  // Validate the explicitly selected existing parent before creating anything:
  // reject links, repository overlap and non-directory parents.
  const parent = await externalDirectory(path.dirname(absolute));
  const root = path.join(parent, name);
  await checkOutsideRepo(root);
  for (let parent = path.dirname(root); ; parent = path.dirname(parent)) {
    if (await exists(path.join(parent, "archive.json")) || await exists(path.join(parent, "migration.json")) ||
        await exists(path.join(parent, FILE)) || await exists(path.join(parent, "search.sqlite"))) throw new Error("Keep catalog separate from evidence and other catalogs");
    if (parent === path.dirname(parent)) break;
  }
  await mkdir(root, { mode: 0o700 }); // exclusive, preserve an interrupted directory
  return root;
}
async function init(input: string) {
  const root = await createCatalogDirectory(input);
  const filename = path.join(root, FILE);
  const db = connect(filename, false);
  try {
    transaction(db, () => {
      db.exec(schema);
      db.exec("PRAGMA application_id=" + APPLICATION_ID + "; PRAGMA user_version=" + SCHEMA_VERSION);
    });
  } finally { db.close(); }
  await chmod(filename, 0o600);
  return root;
}
export async function openCatalog(input: string, readOnly = true) {
  const root = await externalDirectory(input);
  const filename = path.join(root, FILE);
  const info = await lstat(filename);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("Invalid catalog file");
  const db = connect(filename, readOnly);
  try {
    if (db.prepare("PRAGMA application_id").get()?.application_id !== APPLICATION_ID ||
        db.prepare("PRAGMA user_version").get()?.user_version !== SCHEMA_VERSION) throw new Error("Unsupported catalog");
    if (db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok" ||
        db.prepare("PRAGMA foreign_key_check").get() !== undefined) throw new Error("Damaged catalog");
    const n = Number(db.prepare("SELECT count(*) AS n FROM snapshots").get()?.n);
    const m = Number(db.prepare("SELECT count(*) AS n FROM observations").get()?.n);
    if (n > MAX_SNAPSHOTS || m > MAX_OBSERVATIONS) throw new Error("Catalog limit exceeded");
    return { root, db };
  } catch (error) { db.close(); throw error; }
}
export function snapshots(db: DatabaseSync): Snapshot[] {
  return db.prepare("SELECT id,location,scope,kind,status,counts FROM snapshots ORDER BY id").all() as unknown as Snapshot[];
}
export function observations(db: DatabaseSync, id: string): Observation[] {
  const rows = db.prepare("SELECT conversationId,revision,sourceFile,sourceOrdinal,sourceSha256 FROM observations WHERE snapshot_id=?").all(id) as unknown as Observation[];
  return rows.sort((a,b) => a.conversationId < b.conversationId ? -1 : a.conversationId > b.conversationId ? 1 : 0);
}
export function checkSeparate(catalog: string, snapshot: string) {
  if (within(catalog, snapshot) || within(snapshot, catalog)) throw new Error("Catalog and snapshot overlap");
}
async function scan(catalog: string, location: string, scope: string, query?: string, limit = 0) {
  if (!scopeName.test(scope)) throw new Error("Invalid scope");
  const canonical = await externalDirectory(location);
  checkSeparate(catalog, canonical);
  const archive = await openArchive(canonical);
  const summary = archive.summary;
  if (!hash.test(summary.archiveId)) throw new Error("Unsupported archive identity");
  const snapshot: Snapshot = {
    id: summary.archiveId, location: archive.root, scope, kind: summary.kind,
    status: summary.conversationStatus, counts: JSON.stringify(summary.counts),
  };
  const rows: Observation[] = [];
  const matches: Match[] = [];
  let matched = 0;
  for await (const record of archive.records()) {
    const p = record.provenance;
    if (!hash.test(p.recordSha256) || !hash.test(p.sourceSha256)) throw new Error("Missing source provenance");
    rows.push({
      conversationId: record.conversation.conversationId, revision: p.recordSha256, sourceFile: p.sourceFile,
      sourceOrdinal: p.sourceOrdinal, sourceSha256: p.sourceSha256,
    });
    if (rows.length > MAX_OBSERVATIONS) throw new Error("Catalog observation limit exceeded");
    if (query !== undefined && ((record.conversation.title ?? "").toLowerCase().includes(query) ||
        record.conversation.messages.some(m => messageText(m).toLowerCase().includes(query)))) {
      matched++;
      if (matches.length < limit) matches.push({ ...conversationView(record), scope, revision: p.recordSha256 });
    }
  }
  rows.sort((a,b) => a.conversationId < b.conversationId ? -1 : a.conversationId > b.conversationId ? 1 : 0);
  return { snapshot, rows, matches, matched };
}
function sameRegistration(db: DatabaseSync, saved: Snapshot, actual: Awaited<ReturnType<typeof scan>>) {
  if (JSON.stringify(saved) !== JSON.stringify(actual.snapshot) ||
      JSON.stringify(observations(db, saved.id)) !== JSON.stringify(actual.rows))
    throw new Error("Catalog registration differs from verified snapshot");
}
export async function registerSnapshot(root: string, db: DatabaseSync, location: string, scope: string, expectedId?:string) {
  const actual = await scan(root, location, scope);
  const s = actual.snapshot;
  if (expectedId !== undefined && s.id !== expectedId) throw new Error("Imported snapshot identity mismatch");
  return transaction(db, () => {
    const existing = snapshots(db);
    const saved = existing.find(row => row.id === s.id);
    if (saved) { sameRegistration(db, saved, actual); return { unchanged: true, snapshot: s, observations: actual.rows.length }; }
    if (existing.length >= MAX_SNAPSHOTS ||
        Number(db.prepare("SELECT count(*) AS n FROM observations").get()?.n) + actual.rows.length > MAX_OBSERVATIONS)
      throw new Error("Catalog limit exceeded");
    db.prepare("INSERT INTO snapshots(id,location,scope,kind,status,counts) VALUES(?,?,?,?,?,?)").run(s.id,s.location,s.scope,s.kind,s.status,s.counts);
    const insert = db.prepare("INSERT INTO observations(snapshot_id,conversationId,revision,sourceFile,sourceOrdinal,sourceSha256) VALUES(?,?,?,?,?,?)");
    for (const r of actual.rows) insert.run(s.id,r.conversationId,r.revision,r.sourceFile,r.sourceOrdinal,r.sourceSha256);
    return { unchanged: false, snapshot: s, observations: actual.rows.length };
  });
}
function partial(rows: Snapshot[]) { return rows.some(row => row.status === "partial"); }
const emit = (value: unknown) => console.log(JSON.stringify(value, null, 2));
export const CATALOG_COMMANDS = ["catalog-init","catalog-register","catalog-list","catalog-verify","catalog-revisions","catalog-search","catalog-inspect"];
export async function runCatalog(command: string, args: string[]): Promise<number> {
  const [input, first, second, third, fourth, ...rest] = args;
  if (!input || rest.length) throw new Error("Invalid catalog arguments");
  if (command === "catalog-init") {
    if (first !== undefined) throw new Error("Invalid catalog arguments");
    emit({ catalog: await init(input), schemaVersion: SCHEMA_VERSION });
    return 0;
  }
  const {root, db} = await openCatalog(input, command !== "catalog-register");
  try {
    if (command === "catalog-register") {
      if (!first || second !== "--scope" || !third || fourth !== undefined || !scopeName.test(third)) throw new Error("Explicit scope required");
      const result = await registerSnapshot(root,db,first,third);
      emit(result); return result.snapshot.status === "partial" ? 2 : 0;
    }
    const all = snapshots(db);
    if (command === "catalog-list") {
      if (first !== undefined) throw new Error("Invalid catalog arguments");
      emit({ verification: "registration_only", accountCompleteness: "unknown", snapshots: all.map(s => ({
        ...s, counts: JSON.parse(s.counts), observations: Number(db.prepare("SELECT count(*) AS n FROM observations WHERE snapshot_id=?").get(s.id)?.n),
      })) });
      return partial(all) ? 2 : 0;
    }
    if (command === "catalog-revisions") {
      if (!first || !scopeName.test(first) || !second || third !== undefined) throw new Error("Invalid scope or conversation");
      const rows = db.prepare(`SELECT s.id AS snapshotId, s.scope, o.revision, o.sourceFile, o.sourceOrdinal, o.sourceSha256
        FROM observations o JOIN snapshots s ON s.id=o.snapshot_id WHERE s.scope=? AND o.conversationId=? ORDER BY s.id`).all(first,second);
      emit({ verification: "registration_only", accountCompleteness: "unknown", rows, count: rows.length });
      return partial(all.filter(s => s.scope === first)) ? 2 : 0;
    }
    if (command === "catalog-inspect") {
      if (!first || !hash.test(first) || !second || (third !== undefined && (third !== "--branch" || !["all","selected"].includes(fourth ?? ""))))
        throw new Error("Invalid catalog inspection");
      const s = all.find(row => row.id === first);
      const observation = db.prepare("SELECT revision FROM observations WHERE snapshot_id=? AND conversationId=?").get(first,second);
      if (!s || typeof observation?.revision !== "string" || !hash.test(observation.revision)) throw new Error("Unknown or damaged catalog observation");
      const canonical = await externalDirectory(s.location);
      checkSeparate(root,canonical);
      return await runQuery("inspect",[canonical,second,...(third ? [third,fourth!] : [])],{archiveId:s.id,recordSha256:observation.revision});
    }
    if (command === "catalog-verify" || command === "catalog-search") {
      let query: string | undefined;
      let limit = 100;
      if (command === "catalog-verify") {
        if (first !== undefined) throw new Error("Invalid catalog arguments");
      } else {
        if (first !== "--query" || !second?.trim() || (third !== undefined && (third !== "--limit" || !/^\d+$/.test(fourth ?? ""))))
          throw new Error("Invalid catalog search");
        query = second.toLowerCase();
        if (fourth !== undefined) limit = Number(fourth);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error("Search limit must be 1..1000");
      }
      const matches: Match[] = [];
      let matched = 0, checked = 0;
      for (const s of all) {
        const actual = await scan(root,s.location,s.scope,query,Math.max(0,limit-matches.length));
        sameRegistration(db,s,actual);
        matches.push(...actual.matches);
        matched += actual.matched;
        checked += actual.rows.length;
      }
      if (command === "catalog-verify") emit({ verification: "verified", snapshots: all.length, observations: checked, accountCompleteness: "unknown" });
      else emit({ verification: "verified_scan", accountCompleteness: "unknown", rows: matches, count: matches.length, matched, truncated: matched > matches.length });
      return partial(all) ? 2 : 0;
    }
    throw new Error("Unknown catalog command");
  } finally { db.close(); }
}
