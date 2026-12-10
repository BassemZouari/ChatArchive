import { JSON_LIMITS } from "../core/strict-json";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, opendir } from "node:fs/promises";
import path from "node:path";
import { Transform, Writable, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { crc32 } from "node:zlib";
import { openPromise } from "yauzl";

export const LIMITS = {
  fileBytes: 128 * 1024 * 1024, sourceBytes: 1024 * 1024 * 1024,
  entries: 100_000, files: 1000, ...JSON_LIMITS,
  recordBytes: 16 * 1024 * 1024, projectionBytes: 2 * 1024 * 1024 * 1024,
};
export interface SourceFile { name: string; bytes: number; sha256: string }
export type SourceKind = "official" | "pionxzh";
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
/** Select and hash using the same filename, size, and CRC rules for import
 * and read-only verification. A null target discards bytes, not validation. */
async function selectSources(input: string, target: string | null, limits: typeof LIMITS, kind: SourceKind): Promise<SourceSelection> {
  if (target !== null) await mkdir(target, { mode: 0o700 });
  const files: SourceFile[] = [];
  const warnings = new Set<string>();
  let aggregate = 0;
  const names = new Set<string>();
  const select = (name: string) => kind === "official" ? selected(name) :
    !name.includes("/") && /\.json$/i.test(name);
  function validateExporterName(name:string) {
    if (/[<>:"|?*]/.test(name) || /[ .]$/.test(name) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))
      throw new Error("Unsafe exporter filename");
  }
  function register(name: string) {
    validateName(name);
    const key = name.replace(/\/$/, "").normalize("NFC").toLowerCase();
    if (names.has(key)) throw new Error("Duplicate or ambiguous input entry name");
    names.add(key);
    if (names.size > limits.entries) throw new Error("Input entry limit exceeded");
    if (kind === "official" && candidate(name.split("/").at(-1) ?? "") && !selected(name)) throw new Error("Unsupported conversation filename");
    if (kind === "pionxzh" && /\.json$/i.test(name)) {
      if (!select(name)) throw new Error("Use a flat exporter JSON directory");
      validateExporterName(name);
    }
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
    await pipeline(stream, bounded, target === null
      ? new Writable({ write(_chunk, _encoding, callback) { callback(); } })
      : createWriteStream(path.join(target, name), { flags: "wx", mode: 0o600 }));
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
        } else if (select(name)) {
          const stat = await lstat(file);
          if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Conversation input must be a regular file");
          await copy(name, createReadStream(file), stat.size);
        }
      }
    }
    await walk(input, "", 0);
  } else if (kind === "pionxzh" && info.isFile() && select(path.basename(input))) {
    const name=path.basename(input);
    register(name);
    await copy(name, createReadStream(input), info.size);
  } else if (kind === "official" && info.isFile() && path.extname(input).toLowerCase() === ".zip") {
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
  } else throw new Error(kind==="official"?"Input must be a ZIP or extracted export directory":"Input must be a JSON file or flat JSON directory");
  files.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  if (!files.length) throw new Error("No supported conversation JSON files");
  if (kind === "pionxzh") {
    // Parts are checked relative to the exporter's declared total only.
    // Filename labels are not proof of project identity or full account coverage.
    const batches=new Map<string,{total:number;parts:Set<number>}>();
    for (const file of files) {
      const match=/^(chatgpt-export(?:-project-.+)?)-part-(\d+)-of-(\d+)\.json$/i.exec(file.name);
      if (!match) {
        if (/^chatgpt-export.*-part-/i.test(file.name)) warnings.add("unrecognized_export_batch_name");
        continue;
      }
      const part=Number(match[2]), total=Number(match[3]);
      if (!Number.isSafeInteger(part)||!Number.isSafeInteger(total)||part<1||total<2||part>total||total>limits.files) {
        warnings.add("invalid_export_batch_number"); continue;
      }
      const key=match[1]!.normalize("NFC").toLowerCase();
      const batch=batches.get(key)??{total,parts:new Set<number>()};
      if(batch.total!==total||batch.parts.has(part)) warnings.add("ambiguous_export_batch");
      batch.parts.add(part); batches.set(key,batch);
    }
    for(const [key,batch] of batches) {
      if(batch.parts.size!==batch.total) warnings.add("missing_export_batch_parts");
      if(files.some(f=>f.name.normalize("NFC").toLowerCase()===key+".json")) warnings.add("ambiguous_export_batch");
    }
    return {files,warnings:[...warnings].sort()};
  }
  const numbers = files.flatMap(file => {
    const match = numbered.exec(file.name);
    return match ? [Number(match[1])] : [];
  }).sort((a, b) => a - b);
  if (numbers.length && numbers.length !== files.length) throw new Error("Ambiguous combined and numbered conversation files");
  if (new Set(numbers).size !== numbers.length) throw new Error("Duplicate conversation file sequence number");
  if (numbers.some((n, i) => n !== i + (numbers[0] === 0 ? 0 : 1))) warnings.add("numbered_file_sequence_gap");
  return { files, warnings: [...warnings].sort() };
}

export function copySources(input: string, target: string, limits = LIMITS, kind: SourceKind = "official"): Promise<SourceSelection> {
  return selectSources(input, target, limits, kind);
}

/** Hash selected evidence in place without copying any source bytes. */
export function scanSources(input: string, limits = LIMITS, kind: SourceKind = "official"): Promise<SourceSelection> {
  return selectSources(input, null, limits, kind);
}
