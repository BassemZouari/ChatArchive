import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import path from "node:path";

const { version } = JSON.parse(readFileSync("public/manifest.json", "utf8"));
const archive = path.join("dist", "releases", "ChatGPTExporter-" + version + ".zip");
function packageHash() {
  execFileSync(process.execPath, ["scripts/package.mjs"], { stdio: "inherit" });
  return createHash("sha256").update(readFileSync(archive)).digest("hex");
}
const first = packageHash();
const second = packageHash();
assert.equal(second, first, "Package changed between identical builds");
console.log("Reproducible package SHA-256: " + first);
