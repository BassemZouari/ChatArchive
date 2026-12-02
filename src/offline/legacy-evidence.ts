import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, opendir, realpath } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export const LEGACY_LIMITS = {
  entries: 100_000, depth: 64, bytes: 8 * 1024 ** 3, fileBytes: 1024 ** 3,
  jsonBytes: 128 * 1024 ** 2,
};
export interface EvidenceFile { path: string; bytes: number; sha256: string }
export const ordinal = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export const digest = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
export const isDigest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export function safeEvidenceName(name: string): boolean {
  return !!name && name.length <= 4096 && !/[\\:\x00-\x1f\x7f]/.test(name) &&
    name.split("/").every(part => part && part !== "." && part !== "..");
}
export function within(root: string, child: string): boolean {
  const rel = path.relative(root, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
}
/** Canonicalize an explicitly selected existing directory without permitting a
 * final-component link. Callers must check the actual data path for overlap
 * with the installation; a destination parent may also contain the install. */
export async function canonicalDirectory(input: string): Promise<string> {
  const info = await lstat(input);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Expected a regular directory");
  return realpath(input);
}
export async function externalDirectory(input: string): Promise<string> {
  const root = await canonicalDirectory(input);
  await checkOutsideRepo(root);
  return root;
}
export async function checkOutsideRepo(root: string): Promise<void> {
  const repo = await realpath(path.resolve(import.meta.dirname, "../.."));
  if (within(repo, root) || within(root, repo)) throw new Error("Archive and repository must not overlap");
}
async function transfer(source: string, expectedBytes: number, destination?: string): Promise<string> {
  const info = await lstat(source);
  if (!info.isFile() || info.isSymbolicLink() || info.size !== expectedBytes || info.size > LEGACY_LIMITS.fileBytes)
    throw new Error("Unsafe or changed evidence file");
  const hash = createHash("sha256");
  let bytes = 0;
  const stream = createReadStream(source);
  if (destination === undefined) {
    for await (const chunk of stream) {
      bytes += chunk.length;
      if (bytes > expectedBytes) throw new Error("Evidence size changed");
      hash.update(chunk);
    }
  } else {
    await pipeline(stream, new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > expectedBytes) { callback(new Error("Evidence size changed")); return; }
        hash.update(chunk); callback(null, chunk);
      },
    }), createWriteStream(destination, { flags: "wx", mode: 0o600 }));
  }
  if (bytes !== expectedBytes) throw new Error("Evidence size changed");
  return hash.digest("hex");
}
export async function scanEvidence(root: string, maxBytes = LEGACY_LIMITS.bytes, maxEntries = LEGACY_LIMITS.entries): Promise<EvidenceFile[]> {
  const files: EvidenceFile[] = [];
  let entries = 0, bytes = 0;
  async function walk(directory: string, prefix: string, depth: number): Promise<void> {
    if (depth > LEGACY_LIMITS.depth) throw new Error("Evidence depth limit exceeded");
    for await (const entry of await opendir(directory)) {
      const name = prefix + entry.name;
      if (!safeEvidenceName(name) || ++entries > maxEntries) throw new Error("Unsafe or excessive evidence paths");
      const full = path.join(directory, entry.name);
      const info = await lstat(full);
      if (info.isSymbolicLink()) throw new Error("Symbolic link evidence is unsupported");
      if (info.isDirectory()) await walk(full, name + "/", depth + 1);
      else if (info.isFile()) {
        bytes += info.size;
        if (bytes > maxBytes || info.size > LEGACY_LIMITS.fileBytes) throw new Error("Evidence byte limit exceeded");
        files.push({ path: name, bytes: info.size, sha256: await transfer(full, info.size) });
      } else throw new Error("Unsupported evidence entry");
    }
  }
  await walk(root, "", 0);
  return files.sort((a, b) => ordinal(a.path, b.path));
}
export async function copyEvidence(source: string, file: EvidenceFile, target: string): Promise<void> {
  if (await transfer(source, file.bytes, target) !== file.sha256 ||
      await transfer(target, file.bytes) !== file.sha256) throw new Error("Evidence changed during migration");
}
