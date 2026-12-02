import { open, link, mkdtemp, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { parseSourceTimestamp } from "../chatgpt/timestamp";
import type { NormalizedMessage } from "../core/types";
import { checkOutsideRepo, within } from "./legacy-evidence";
import { openArchive, conversationView, messageView, messageText, type ArchiveRecord } from "./query";

export const QUERY_COMMANDS = ["stats", "list", "search", "inspect", "export"];
export const HELP = [
  "ChatArchive offline technical preview",
  "  index-init INDEX | index-sync INDEX CATALOG | index-status INDEX | index-verify INDEX",
  "  index-search INDEX --query TEXT [--unit messages|conversations] [--mode literal|phrase|tokens]",
  "    [--scope LABEL] [--project ID] [--role ROLE] [--branch all|selected] [--from DATE] [--to DATE]",
  "    [--conversation ID] [--revision HASH] [--snapshot ID] [--limit N] [--offset N --generation N]",
  "  index-conversation INDEX SNAPSHOT-ID CONVERSATION-ID [--branch all|selected]",
  "  index-message INDEX SNAPSHOT-ID CONVERSATION-ID NODE-ID [--before N] [--after N] [--leaf NODE-ID]",
  "  Indexed discovery is cached, not current source verification; index-message re-verifies the snapshot.",
  "  catalog-init CATALOG",
  "  catalog-register CATALOG SNAPSHOT --scope LABEL",
  "  catalog-list CATALOG | catalog-verify CATALOG",
  "  catalog-revisions CATALOG SCOPE CONVERSATION-ID",
  "  catalog-search CATALOG --query TEXT [--limit N]",
  "  catalog-inspect CATALOG SNAPSHOT-ID CONVERSATION-ID [--branch all|selected]",
  "  ingest-export SOURCE DESTINATION --format official|pionxzh --catalog CATALOG --index INDEX --scope LABEL",
  "  import SOURCE DESTINATION",
  "  import-pionxzh JSON-FILE|FLAT-JSON-DIRECTORY DESTINATION",
  "  verify ARCHIVE",
  "  stats ARCHIVE",
  "  list ARCHIVE [--query TEXT] [--from DATE] [--to DATE] [--branch all|selected]",
  "  search ARCHIVE --query TEXT [--from DATE] [--to DATE] [--branch all|selected]",
  "  inspect ARCHIVE ID [--branch all|selected]",
  "  export ARCHIVE --output FILE [--format json|csv|markdown] [--unit messages|conversations]",
  "    [--id ID] [--message-id ID] [--query TEXT] [--from DATE] [--to DATE] [--branch all|selected]",
  "  search-ordered MIGRATED-ARCHIVE --query TEXT",
  "  inspect-ordered MIGRATED-ARCHIVE ID REVISION",
  "  Ordered commands verify separate observation revisions; graph coverage remains separate.",
  "  plan-legacy SOURCE | migrate-legacy SOURCE DESTINATION PLAN-ID | verify-legacy ARCHIVE",
  "Dates: YYYY-MM-DD (UTC midnight) or explicitly zoned ISO; from inclusive, to exclusive.",
  "List/search and conversation exports filter conversation creation; message exports filter message creation.",
  "Only validated records are queried; stats includes unresolved records. Exit 0 reconciled, 2 partial, 1 failed.",
  "Output files must be new and outside the archive and installation. JSON preserves exported fields; raw evidence remains in the archive.",
].join("\n");

class UsageError extends Error {}
function boundary(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  try {
    const parsed = parseSourceTimestamp(/^\d{4}-\d{2}-\d{2}$/.test(value) ? value + "T00:00:00Z" : value);
    if (parsed === null) throw new Error();
    return parsed;
  } catch { throw new UsageError("Invalid date; use YYYY-MM-DD or explicitly zoned ISO."); }
}
function inRange(time: number | null, from?: number, to?: number) {
  return (from === undefined && to === undefined) || (time !== null && (from === undefined || time >= from) && (to === undefined || time < to));
}
function messages(record: ArchiveRecord, branch: string): NormalizedMessage[] {
  const c = record.conversation;
  if (branch === "all") return [...c.messages].sort((a,b) => a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0);
  const nodes = new Map(c.nodes.map(n => [n.id,n]));
  const byNode = new Map(c.messages.map(m => [m.nodeId,m]));
  const selected: NormalizedMessage[] = [];
  const seen = new Set<string>();
  let id = c.currentNodeId;
  while (id !== null && !seen.has(id)) {
    seen.add(id);
    const message = byNode.get(id);
    if (message) selected.push(message);
    id = nodes.get(id)?.parentId ?? null;
  }
  return selected.reverse();
}
function detailView(record: ArchiveRecord, branch: string, selected: NormalizedMessage[]) {
  const c = record.conversation;
  // Keep the entire graph even when message display is limited to the selected path.
  return { ...conversationView(record), branch, rootNodeIds: c.rootNodeIds,
    nodes: c.nodes.map(({id, messageId, parentId, childIds}) => ({id, messageId, parentId, childIds})),
    messages: selected.map(m => messageView(record,m)), findings: c.findings };
}
type Row = Record<string, unknown>;
type Writer = (text: string) => Promise<void>;
const stdout: Writer = text => new Promise((resolve,reject) => process.stdout.write(text, error => error ? reject(error) : resolve()));

/** Prefix formula-like strings, including whitespace/control-prefixed variants. JSON remains exact. */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value);
  if (typeof value === "string" && (/^[\s\uFEFF]*[=+\-@＝＋－＠]/u.test(text) || /^[\t\r\n]/.test(text))) text = "'" + text;
  return '"' + text.replaceAll('"','""') + '"';
}
const conversationColumns = ["conversationId","logicalKey","title","validationStatus","created","updated","currentNodeId","messageCount","provenance","branch","rootNodeIds","nodes","messages","findings","sourceMetadata"];
const messageColumns = [...conversationColumns.slice(0,9),"messageId","nodeId","parentNodeId","childNodeIds","role","selected","messageCreated","messageUpdated","content","parts","sourceMetadata"];
function markdownRow(row: Row): string {
  const metadata = { ...row };
  delete metadata.content; delete metadata.parts; delete metadata.messages;
  const indent = (s: string) => s.replace(/\r\n?/g,"\n").split("\n").map(line => "    " + line).join("\n");
  const lines = ["## " + (row.messageId ? "Message" : "Conversation"), "", indent(JSON.stringify(metadata,null,2)), ""];
  if (typeof row.content === "string") lines.push(indent(row.content),"");
  if (Array.isArray(row.messages)) for (const message of row.messages) lines.push(markdownRow(message as Row));
  return lines.join("\n") + "\n";
}

async function exportTo(root: string, output: string, produce: (write: Writer) => Promise<void>) {
  const absolute = path.resolve(output);
  const parent = await realpath(path.dirname(absolute));
  const target = path.join(parent,path.basename(absolute));
  await checkOutsideRepo(target);
  if (within(root,target) || within(target,root)) throw new Error("Export overlaps archive");
  // Stage privately, then publish with an exclusive hard link. No replacement of existing files.
  const staging = await mkdtemp(path.join(parent,".chatarchive-output-"));
  const file = path.join(staging,"result");
  try {
    const handle = await open(file,"wx",0o600);
    try { await produce(async text => { await handle.writeFile(text,"utf8"); }); await handle.sync(); }
    finally { await handle.close(); }
    await link(file,target);
  } finally { await rm(staging,{recursive:true,force:true}); }
}

export async function runQuery(command: string, args: string[], expected?: {archiveId: string; recordSha256: string}): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals:true, strict:true, options: {
      query:{type:"string"}, from:{type:"string"}, to:{type:"string"}, branch:{type:"string"},
      id:{type:"string"}, "message-id":{type:"string"}, unit:{type:"string"}, format:{type:"string"}, output:{type:"string"},
    } });
  } catch { throw new UsageError("Unknown or malformed option. See --help."); }
  const v = parsed.values;
  const allowed = command === "stats" ? [] : command === "inspect" ? ["branch"] :
    command === "export" ? ["query","from","to","branch","id","message-id","unit","format","output"] : ["query","from","to","branch"];
  if (Object.keys(v).some(key => !allowed.includes(key))) throw new UsageError("Option is not supported by this command.");
  const [input, inspectId] = parsed.positionals;
  if (!input || parsed.positionals.length !== (command === "inspect" ? 2 : 1)) throw new UsageError("Wrong number of arguments. See --help.");
  const branch = v.branch ?? "all", unit = v.unit ?? (command === "export" ? "messages" : "conversations"), format = v.format ?? "json";
  if (!["all","selected"].includes(branch) || !["messages","conversations"].includes(unit) || !["json","csv","markdown"].includes(format))
    throw new UsageError("Unsupported branch, unit or format.");
  if (command === "search" && !v.query?.trim()) throw new UsageError("Search requires --query TEXT.");
  if (command === "export" && !v.output) throw new UsageError("Export requires --output FILE.");
  if (v["message-id"] !== undefined && unit !== "messages") throw new UsageError("--message-id requires message export.");
  const from = boundary(v.from), to = boundary(v.to);
  if (from !== undefined && to !== undefined && from >= to) throw new UsageError("--from must precede --to.");
  const query = v.query?.toLowerCase();
  process.stderr.write("Verifying archive evidence...\n");
  const archive = await openArchive(input);
  if (expected && archive.summary.archiveId !== expected.archiveId) throw new Error("Registered archive identity mismatch");
  const {unresolved,...summary} = archive.summary;
  if (command === "stats") {
    await stdout(JSON.stringify({...summary,unresolved},null,2)+"\n");
    return summary.conversationStatus === "partial" ? 2 : 0;
  }
  async function* rows(): AsyncGenerator<Row> {
    for await (const record of archive.records(inspectId ?? v.id)) {
      if (expected && record.provenance.recordSha256 !== expected.recordSha256) throw new Error("Registered revision mismatch");
      const c = record.conversation;
      const available = messages(record,branch);
      const titleMatches = query === undefined || (c.title ?? "").toLowerCase().includes(query);
      const matching = available.filter(m => titleMatches || messageText(m).toLowerCase().includes(query!));
      if (command === "export" && unit === "messages") {
        for (const m of matching) if (inRange(m.createTime,from,to) && (v["message-id"] === undefined || v["message-id"] === m.id))
          yield messageView(record,m);
      } else {
        if (!inRange(c.createTime,from,to) || (!titleMatches && !matching.length)) continue;
        yield command === "list" || command === "search" ? conversationView(record) : detailView(record,branch,available);
      }
    }
  }
  process.stderr.write("Reading validated records...\n");
  let count = 0;
  const produce = async (write: Writer) => {
    const allColumns = unit === "messages" ? messageColumns : conversationColumns;
    const columns = summary.kind === "chatarchive-pionxzh-snapshot" ? allColumns : allColumns.filter(key => key !== "sourceMetadata");
    if (format === "json") await write(JSON.stringify({...summary,branch,unit}).slice(0,-1)+',"rows":[\n');
    else if (format === "csv") await write([...columns,"archiveConversationStatus","accountCompleteness"].map(csvCell).join(",")+"\r\n");
    else await write("# ChatArchive export\n\nArchive status: "+summary.conversationStatus+"; account completeness: unknown.\n\n");
    for await (const row of rows()) {
      if (format === "json") await write((count ? ",\n" : "")+JSON.stringify(row));
      else if (format === "csv") await write([...columns.map(key => row[key]),summary.conversationStatus,"unknown"].map(csvCell).join(",")+"\r\n");
      else await write(markdownRow(row));
      count++;
      if (count % 1000 === 0) process.stderr.write("Processed " + count + " output rows.\n");
    }

    if (format === "json") await write('\n],"count":'+count+'}\n');
  };
  if (command === "export") {
    await exportTo(archive.root,v.output!,produce);
    await stdout(JSON.stringify({...summary,format,unit,branch,count})+"\n");
  } else {
    await produce(stdout);
  }
  process.stderr.write("Finished " + count + " output rows.\n");
  if (command === "inspect" && count === 0) throw new UsageError("No validated conversation with that ID. Use stats to inspect unresolved records.");
  return summary.conversationStatus === "partial" ? 2 : 0;
}
export function safeUsageMessage(error: unknown): string | undefined {
  return error instanceof UsageError ? error.message : undefined;
}
