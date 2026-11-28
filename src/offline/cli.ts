import { inspectLegacy, migrateLegacy, verifyLegacy } from "./legacy-migration";
import { importOfficial, verifyOfficial } from "./importer";

const [command, input, output, ...extra] = process.argv.slice(2);
try {
  if (command === "plan-legacy" || command === "migrate-legacy" || command === "verify-legacy") {
    if (!input || (command === "migrate-legacy" ? !output || extra.length !== 1 || !/^[a-f0-9]{64}$/.test(extra[0]!) : output !== undefined || extra.length))
      throw new Error("Invalid legacy migration command");
    const plan = command === "plan-legacy" ? await inspectLegacy(input) : command === "migrate-legacy" ?
      await migrateLegacy(input, output!, extra[0]!) : await verifyLegacy(input);
    console.log(JSON.stringify({ planId: plan.planId, conversationStatus: plan.conversationStatus,
      accountCompleteness: plan.accountCompleteness, auxiliaryStatus: plan.auxiliaryStatus,
      files: plan.files.length, validated: plan.records.filter(row => row.status === "validated").length,
      unresolved: plan.records.filter(row => row.status === "unresolved").length, findings: plan.findings }, null, 2));
    if (plan.conversationStatus === "partial") process.exitCode = 2;
  } else {
    if (extra.length || !input || !((command === "import" && output) || (command === "verify" && !output))) {
      throw new Error("Usage: import <source.zip|directory> <new-output-directory> | verify <snapshot-directory>");
    }
    const result = command === "import" ? await importOfficial(input, output!) :
      { manifest: await verifyOfficial(input), unchanged: true };
    const { conversationStatus, counts, accountCompleteness, assetCompleteness, sourceFiles } = result.manifest;
    console.log(JSON.stringify({ unchanged: result.unchanged, conversationStatus, counts, accountCompleteness,
      assetCompleteness, sourceFileCount: sourceFiles.length }, null, 2));
    if (conversationStatus === "partial") process.exitCode = 2;
  }
} catch {
  console.error("Import or verification failed. Input or destination may be invalid, unsupported, over limits, incomplete or damaged. Existing evidence is preserved. Check the documented format and use a new destination if necessary.");
  process.exitCode = 1;
}
