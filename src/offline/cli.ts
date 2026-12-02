import { INDEX_COMMANDS, runIndex, IndexError } from "./indexed";
import { IngestError, runIngest } from "./ingest";
import { queryOrdered } from "./ordered-query";
import { CATALOG_COMMANDS, runCatalog } from "./catalog";
import { HELP, QUERY_COMMANDS, runQuery, safeUsageMessage } from "./commands";
import { OFFLINE_VERSION } from "./version";
import { inspectLegacy, migrateLegacy, verifyLegacy } from "./legacy-migration";
import { importOfficial, importPionxzh, verifyOfficial } from "./importer";

const [command, input, output, ...extra] = process.argv.slice(2);
try {
  if (!command || command === "--help" || command === "help" || (input === "--help" && !output)) {
    console.log(HELP);
  } else if (command === "--version") {
    console.log(OFFLINE_VERSION);
  } else if (command === "search-ordered" || command === "inspect-ordered") {
    if (!input || (command === "search-ordered" ? output !== "--query" || extra.length !== 1 || !extra[0]!.trim() :
      !output || !/^[A-Za-z0-9_-]{1,256}$/.test(output) || extra.length !== 1 || !/^[a-f0-9]{64}$/.test(extra[0]!)))
      throw new Error("Invalid ordered history command");
    const result=await queryOrdered(input,command==="search-ordered"?{query:extra[0]!}:{id:output!,revision:extra[0]!});
    console.log(JSON.stringify(result,null,2));
    process.exitCode=command==="inspect-ordered" && !result.count?1:result.orderedStatus==="partial"?2:0;
  } else if (command === "ingest-export") {
    process.exitCode = await runIngest(process.argv.slice(3));
  } else if (INDEX_COMMANDS.includes(command)) {
    process.exitCode = await runIndex(command, process.argv.slice(3));
  } else if (CATALOG_COMMANDS.includes(command)) {
    process.exitCode = await runCatalog(command, process.argv.slice(3));
  } else if (QUERY_COMMANDS.includes(command)) {
    process.exitCode = await runQuery(command, process.argv.slice(3));
  } else if (command === "plan-legacy" || command === "migrate-legacy" || command === "verify-legacy") {
    if (!input || (command === "migrate-legacy" ? !output || extra.length !== 1 || !/^[a-f0-9]{64}$/.test(extra[0]!) : output !== undefined || extra.length))
      throw new Error("Invalid legacy migration command");
    console.error("Checking legacy evidence...");
    const plan = command === "plan-legacy" ? await inspectLegacy(input) : command === "migrate-legacy" ?
      await migrateLegacy(input, output!, extra[0]!) : await verifyLegacy(input);
    console.log(JSON.stringify({ planId: plan.planId, conversationStatus: plan.conversationStatus,
      accountCompleteness: plan.accountCompleteness, auxiliaryStatus: plan.auxiliaryStatus,
      files: plan.files.length, validated: plan.records.filter(row => row.status === "validated").length,
      unresolved: plan.records.filter(row => row.status === "unresolved").length, findings: plan.findings }, null, 2));
    if (plan.conversationStatus === "partial") process.exitCode = 2;
  } else {
    if (extra.length || !input || !(((command === "import" || command === "import-pionxzh") && output) || (command === "verify" && !output))) {
      throw new Error("Usage: import SOURCE DESTINATION | import-pionxzh JSON-FILE|DIRECTORY DESTINATION | verify ARCHIVE");
    }
    console.error(command !== "verify" ? "Importing source evidence..." : "Verifying archive evidence...");
    const result = command !== "verify" ? await (command==="import-pionxzh"?importPionxzh:importOfficial)(input,output!) :
      { manifest: await verifyOfficial(input), unchanged: true };
    const { conversationStatus, counts, accountCompleteness, assetCompleteness, sourceFiles } = result.manifest;
    console.log(JSON.stringify({ unchanged: result.unchanged, conversationStatus, counts, accountCompleteness,
      assetCompleteness, sourceFileCount: sourceFiles.length,
      ...(result.manifest.acquisition?{kind:result.manifest.kind,snapshotId:result.manifest.snapshotId,acquisition:result.manifest.acquisition,sourceWarnings:result.manifest.sourceWarnings}:{}) }, null, 2));
    if (conversationStatus === "partial") process.exitCode = 2;
  }
} catch (error) {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  const filesystemHint = code === "EEXIST" ? "Destination exists. Choose a new output file or directory." :
    code === "ENOENT" ? "Input or destination parent not found. Check both paths." :
    code === "EACCES" || code === "EPERM" ? "Filesystem permission denied. Check the selected paths and filesystem." :
    code === "ENOSPC" ? "Insufficient disk space. Preserve the original evidence and use a new destination." : undefined;
  console.error((error instanceof IndexError || error instanceof IngestError ? error.message : safeUsageMessage(error)) ?? filesystemHint ?? "Operation failed. Check input format, integrity, resource limits and destination permissions. Existing evidence is preserved; export requires a new file outside the archive and installation. See --help.");
  process.exitCode = 1;
}
