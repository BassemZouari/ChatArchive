import { execFileSync } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";

const staged = process.argv.includes("--staged");
const root = process.cwd();
const indexOnly = staged || process.argv.includes("--index");
const maxBytes = 8 * 1024 * 1024;
const names = gitNames(staged, indexOnly);
const index = indexOnly ? indexEntries() : new Map();
const forbiddenPaths = /(?:^|\/)(?:captures|exports|archives|private|live-data|browser-profile|research\/repos|ChatGPTExport-[^/]+|node_modules|dist|test-results|playwright-report|coverage)(?:\/|$)/i;
const forbiddenExtensions = /\.(?:har|crx|p12|pem|key|zip|log|sqlite|db)$/i;
const forbiddenEnvironment = /(?:^|\/)\.env(?:\.(?!example$)[^/]+)?$/i;
const patterns = [
  {
    label: "authorization credential",
    regex: /\b(?:authorization|proxy-authorization|x-authorization)\s*[:=]\s*["']?(?:Bearer|Basic)\s+(?!\[REDACTED\])[A-Za-z0-9._~+/=-]{12,}/gi,
  },
  {
    label: "ChatGPT session cookie",
    regex: /\b(?:__Secure-next-auth\.session-token|__Host-next-auth\.csrf-token|auth_token|_puid)=(?!\[REDACTED\])[A-Za-z0-9%._~+/=-]{12,}/gi,
  },
  {
    label: "JSON web token",
    regex: /\beyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/g,
  },
  {
    label: "signed URL credential",
    regex: /[?&](?:x-amz-signature|signature|sig|token)=(?!%?5B?REDACTED)[A-Za-z0-9%._~+/=-]{12,}/gi,
  },
  {
    label: "private key",
    regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
  },
  {
    label: "common API token",
    regex: /\b(?:ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|sk-[A-Za-z0-9_-]{24,}|xai-[A-Za-z0-9_-]{24,})\b/g,
  },
];
const findings = [];

for (const name of names) {
  if (forbiddenPaths.test(name) || forbiddenExtensions.test(name) || forbiddenEnvironment.test(name)) {
    findings.push("Private artifact path or extension is forbidden (path withheld).");
    continue;
  }
  let content;
  try {
    let bytes;
    if (indexOnly) {
      const entry = index.get(name);
      if (!entry || !["100644", "100755"].includes(entry.mode)) throw new Error("unsupported index entry");
      bytes = git(["cat-file", "blob", entry.oid]);
    } else {
      const filename = path.join(root, name);
      const info = await lstat(filename);
      if (!info.isFile() || info.isSymbolicLink() || info.size > maxBytes) throw new Error("unsupported file");
      bytes = await readFile(filename);
    }
    if (bytes.length > maxBytes || bytes.includes(0)) throw new Error("unsupported binary or oversized file");
    content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    findings.push("A file could not be inspected safely (path withheld).");
    continue;
  }
  for (const pattern of patterns) {
    pattern.regex.lastIndex = 0;
    for (const match of content.matchAll(pattern.regex)) {
      const line = content.slice(0, match.index).split("\n").length;
      findings.push("File at line " + line + ": possible " + pattern.label + " (path and value withheld)");
    }
  }
}

if (findings.length) {
  console.error("Privacy check failed:\n" + findings.map((finding) => `- ${finding}`).join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Privacy check passed for ${names.length} ${staged ? "staged" : indexOnly ? "index" : "tracked/unignored"} files.`);
}

function git(args) {
  return execFileSync("git", args, { cwd: root, maxBuffer: maxBytes + 1024, stdio: ["ignore", "pipe", "pipe"] });
}

function decodeNames(bytes) {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes).split("\u0000").filter(Boolean);
}

function gitNames(onlyStaged, onlyIndex) {
  const args = onlyStaged
    ? ["diff", "--cached", "--name-only", "--no-renames", "--diff-filter=ACMT", "-z"]
    : ["ls-files", "--cached", ...(onlyIndex ? [] : ["--others", "--exclude-standard"]), "-z"];
  return [...new Set(decodeNames(git(args)))];
}

function indexEntries() {
  const entries = new Map();
  for (const record of decodeNames(git(["ls-files", "--stage", "-z"]))) {
    const match = /^([0-7]{6}) ([a-f0-9]{40,64}) ([0-3])\t([\s\S]+)$/.exec(record);
    if (!match || match[3] !== "0") throw new Error("Unmerged or invalid Git index; privacy check cannot proceed.");
    entries.set(match[4], { mode: match[1], oid: match[2] });
  }
  return entries;
}
