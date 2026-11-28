import { importOfficial, verifyOfficial } from "./importer";

const [command, input, output, ...extra] = process.argv.slice(2);
try {
  if (extra.length || !input || !((command === "import" && output) || (command === "verify" && !output))) {
    throw new Error("Usage: import <source.zip|directory> <new-output-directory> | verify <snapshot-directory>");
  }
  const result = command === "import" ? await importOfficial(input, output!) :
    { manifest: await verifyOfficial(input), unchanged: true };
  const { conversationStatus, counts, accountCompleteness, assetCompleteness, sourceFiles } = result.manifest;
  console.log(JSON.stringify({ unchanged: result.unchanged, conversationStatus, counts, accountCompleteness,
    assetCompleteness, sourceFileCount: sourceFiles.length }, null, 2));
  if (conversationStatus === "partial") process.exitCode = 2;
} catch {
  console.error("Import or verification failed. Input or destination may be invalid, unsupported, over limits, incomplete or damaged. Existing evidence is preserved. Check the documented format and use a new destination if necessary.");
  process.exitCode = 1;
}
