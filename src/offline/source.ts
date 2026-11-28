import { JSON_LIMITS } from "../core/strict-json";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, opendir } from "node:fs/promises";
import path from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { crc32 } from "node:zlib";
import { openPromise } from "yauzl";

export const LIMITS = {
  fileBytes: 128 * 1024 * 1024, sourceBytes: 1024 * 1024 * 1024,
  entries: 100_000, files: 1000, ...JSON_LIMITS,
  recordBytes: 16 * 1024 * 1024, projectionBytes: 2 * 1024 * 1024 * 1024,
};
export interface SourceFile { name: string; bytes: number; sha256: string }
export interface SourceSelection { files: SourceFile[]; warnings: string[] }
const numbered = /^conversations[-_](\d{1,6})\.json$/;
const selected = (name: string) => name === "conversations.json" || numbered.test(name);
const candidate = (name: string) => /^conversations.*\.json$/i.test(name);

function validateName(name: string): void {
  if (!name || name.length > 4096 || /[\\:\x00-\x1f\x7f]/.test(name) || name.startsWith("/") ||
      name.replace(/\/$/, "").split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("Unsafe input entry name");
  }
}
export async function copySources(input: string, target: string, limits = LIMITS): Promise<SourceSelection> {
  await mkdir(target, { mode: 0o700 });
  const files: SourceFile[] = [];
  const warnings = new Set<string>();
  let aggregate = 0;
  const names = new Set<string>();
  function register(name: string) {
    validateName(name);
    const key = name.replace(/\/$/, "").normalize("NFC").toLowerCase();
    if (names.has(key)) throw new Error("Duplicate or ambiguous input entry name");
    names.add(key);
    if (names.size > limits.entries) throw new Error("Input entry limit exceeded");
    if (candidate(name.split("/").at(-1) ?? "") && !selected(name)) throw new Error("Unsupported conversation filename");
  }
  async function copy(name: string, stream: Readable, declared: number, expectedCrc?: number) {
    if (files.length >= limits.files || !Number.isSafeInteger(declared) || declared < 0 ||
        declared > limits.fileBytes || aggregate + declared > limits.sourceBytes) {
      stream.destroy();
      throw new Error("Conversation source size or file-count limit exceeded");
    }
    const hash = createHash("sha256");
    let bytes = 0, crc = 0;
    const bounded = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > declared || bytes > limits.fileBytes || aggregate + bytes > limits.sourceBytes) {
          callback(new Error("Source stream exceeded size limit")); return;
        }
        hash.update(chunk);
        if (expectedCrc !== undefined) crc = crc32(chunk, crc);
        callback(null, chunk);
      },
    });
    await pipeline(stream, bounded, createWriteStream(path.join(target, name), { flags: "wx", mode: 0o600 }));
    if (bytes !== declared || (expectedCrc !== undefined && crc !== expectedCrc)) throw new Error("Source size or ZIP CRC mismatch");
    aggregate += bytes;
    files.push({ name, bytes, sha256: hash.digest("hex") });
  }
  const info = await lstat(input);
  if (info.isSymbolicLink()) throw new Error("Symbolic link input is unsupported");
  if (info.isDirectory()) {
    // Enumerate nested names too, but never copy nested entries or follow links.
    // This gives extracted and ZIP layouts the same conversation-file boundary.
    async function walk(directory: string, prefix: string, depth: number): Promise<void> {
      if (depth > limits.depth) throw new Error("Input directory depth limit exceeded");
      for await (const entry of await opendir(directory)) {
        const name = prefix + entry.name;
        register(name);
        if (entry.isSymbolicLink()) throw new Error("Symbolic link input entry is unsupported");
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          await walk(file, name + "/", depth + 1);
        } else if (selected(name)) {
          const stat = await lstat(file);
          if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Conversation input must be a regular file");
          await copy(name, createReadStream(file), stat.size);
        }
      }
    }
    await walk(input, "", 0);
  } else if (info.isFile() && path.extname(input).toLowerCase() === ".zip") {
    const zip = await openPromise(input, { lazyEntries: true, autoClose: false, strictFileNames: true, validateEntrySizes: true });
    try {
      if (zip.entryCount > limits.entries) throw new Error("ZIP entry count limit exceeded");
      for await (const entry of zip.eachEntry()) {
        register(entry.fileName);
        const unixMode = entry.externalFileAttributes >>> 16;
        if ((unixMode & 0o170000) === 0o120000) throw new Error("ZIP symbolic links are unsupported");
        if (!selected(entry.fileName)) continue;
        if (entry.isEncrypted() || !entry.canDecodeFileData()) throw new Error("Unsupported ZIP entry encoding");
        if (entry.uncompressedSize > limits.fileBytes || aggregate + entry.uncompressedSize > limits.sourceBytes)
          throw new Error("Conversation ZIP entry exceeds size limit");
        await copy(entry.fileName, await zip.openReadStreamPromise(entry), entry.uncompressedSize, entry.crc32);
      }
    } finally { zip.close(); }
  } else throw new Error("Input must be a ZIP or extracted export directory");
  files.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  if (!files.length) throw new Error("No supported conversation JSON files");
  const numbers = files.flatMap(file => {
    const match = numbered.exec(file.name);
    return match ? [Number(match[1])] : [];
  }).sort((a, b) => a - b);
  if (numbers.length && numbers.length !== files.length) throw new Error("Ambiguous combined and numbered conversation files");
  if (new Set(numbers).size !== numbers.length) throw new Error("Duplicate conversation file sequence number");
  if (numbers.some((n, i) => n !== i + 1)) warnings.add("numbered_file_sequence_gap");
  return { files, warnings: [...warnings].sort() };
}
