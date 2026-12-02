import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { importOfficial, importPionxzh, recordPath, verifyOfficial } from "../../src/offline/importer";
import { prettyJson } from "../../src/core/serialization";
import { conversationDetail } from "../fixtures/chatgpt";

vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return { ...real, mkdir: vi.fn(real.mkdir), mkdtemp: vi.fn(real.mkdtemp), writeFile: vi.fn(real.writeFile), rm: vi.fn(real.rm) };
});
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  return { ...real, createWriteStream: vi.fn(real.createWriteStream) };
});

const digest = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
async function fixture(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), "chatarchive-in-place-"));
  try { await run(root); } finally { await rm(root, { recursive: true, force: true }); }
}
describe("in-place snapshot verification", () => {
  it.each(["official", "pionxzh"] as const)("reconstructs the %s snapshot without creating files or directories", async kind => fixture(async root => {
    const input = path.join(root, "input");
    const archive = path.join(root, "archive");
    await mkdir(input);
    await writeFile(path.join(input, "conversations.json"), JSON.stringify([conversationDetail()]));
    const imported = await (kind === "official" ? importOfficial : importPionxzh)(input, archive);
    const before = await readdir(root);
    vi.clearAllMocks();
    expect(await verifyOfficial(archive)).toEqual(imported.manifest);
    expect(await readdir(root)).toEqual(before);
    for (const writer of [mkdir, mkdtemp, writeFile, createWriteStream, rm]) expect(writer).not.toHaveBeenCalled();
  }));
  it("refuses missing and extra paths, altered raw bytes, and self-consistent forged derived hashes", async () => fixture(async root => {
    const input = path.join(root, "input");
    const archive = path.join(root, "archive");
    await mkdir(input);
    await writeFile(path.join(input, "conversations.json"), JSON.stringify([conversationDetail()]));
    await importOfficial(input, archive);
    const source = path.join(archive, "source", "conversations.json");
    const projection = path.join(archive, recordPath("conversation-1"));
    const manifest = path.join(archive, "archive.json");
    const originalSource = await readFile(source);
    const originalProjection = await readFile(projection);
    const originalManifest = await readFile(manifest);
    const extra = path.join(archive, "records", "unexpected.json");
    await writeFile(extra, "{}");
    await expect(verifyOfficial(archive)).rejects.toThrow();
    await rm(extra);
    const extraDirectory = path.join(archive, "unexpected");
    await mkdir(extraDirectory);
    await expect(verifyOfficial(archive)).rejects.toThrow();
    await rm(extraDirectory, { recursive: true });
    await rm(projection);
    await expect(verifyOfficial(archive)).rejects.toThrow();
    await writeFile(projection, originalProjection);
    await writeFile(source, Buffer.concat([originalSource, Buffer.from(" ")]));
    await expect(verifyOfficial(archive)).rejects.toThrow();
    await writeFile(source, originalSource);
    const forgedProjection = Buffer.from(JSON.stringify({ ...JSON.parse(originalProjection.toString()), title: "forged" }) + "\n");
    const forgedManifest = JSON.parse(originalManifest.toString());
    forgedManifest.records[0].projection.sha256 = digest(forgedProjection);
    await writeFile(projection, forgedProjection);
    await writeFile(manifest, prettyJson(forgedManifest));
    await expect(verifyOfficial(archive)).rejects.toThrow();
    // Verification refuses, rather than repairing or overwriting, corrupt evidence.
    expect(await readFile(projection)).toEqual(forgedProjection);
    await writeFile(projection, originalProjection);
    await writeFile(manifest, originalManifest);
    expect((await verifyOfficial(archive)).counts.valid).toBe(1);
  }));
});
