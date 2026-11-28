import { build } from "esbuild";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const output = path.resolve("dist/offline/cli.mjs");
const result = await build({
  entryPoints: ["src/offline/cli.ts"], outfile: output,
  bundle: true, platform: "node", format: "esm", target: "node24",
  packages: "external", write: false,
});
if (result.outputFiles.length !== 1) throw new Error("Unexpected offline build output");
await mkdir(path.dirname(output), { recursive: true });
// Test suites and package builds may run concurrently. Publish a complete file
// from the same filesystem, never truncate the executable another process reads.
const staging = await mkdtemp(path.join(path.dirname(output), ".build-"));
try {
  const candidate = path.join(staging, "cli.mjs");
  await writeFile(candidate, result.outputFiles[0].contents, { flag: "wx" });
  for (let attempt = 0; ; attempt++) {
    try { await rename(candidate, output); break; }
    catch (error) {
      if (process.platform !== "win32" || !["EACCES","EPERM","EBUSY"].includes(error.code) || attempt >= 4) throw error;
      await delay(25 * (attempt + 1));
    }
  }
} finally { await rm(staging, { recursive: true, force: true }); }
