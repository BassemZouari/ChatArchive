import type { ArchiveFileSystem } from "../core/filesystem";
import { IncrementalSha256 } from "../core/sha256-stream";
import { isJsonObject, stableStringify } from "../core/json";
import { sha256Hex } from "../core/hash";
import { toJsonValue } from "../core/serialization";

export interface AuxiliaryEvidenceReader {
  text(path: string): Promise<string | undefined>;
  matches(path: string, digest: string, bytes?: number): Promise<boolean>;
}

const hash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const canonical = (value: unknown) => stableStringify(toJsonValue(value));
async function object(reader: AuxiliaryEvidenceReader, path: string) {
  const text = await reader.text(path);
  if (text === undefined) throw new Error("Missing auxiliary evidence");
  const value: unknown = JSON.parse(text);
  if (!isJsonObject(value)) throw new Error("Invalid auxiliary object");
  return value;
}

export async function validateAccountEvidence(reader: AuxiliaryEvidenceReader, workspace: string): Promise<boolean> {
  try {
    const manifest = await object(reader, "source/account/artifacts-complete.json");
    const expected = new Set(["session_metadata", "memories", "custom_instructions", "settings", "beta_features"]);
    if (manifest.schemaVersion !== 1 || manifest.provider !== "chatgpt-web" || manifest.workspaceFingerprint !== workspace ||
        manifest.status !== "complete" || typeof manifest.capturedAt !== "string" || !Number.isFinite(Date.parse(manifest.capturedAt)) ||
        !Array.isArray(manifest.artifacts) || manifest.artifacts.length !== expected.size) return false;
    for (const artifact of manifest.artifacts) {
      if (!isJsonObject(artifact) || typeof artifact.kind !== "string" || !expected.delete(artifact.kind) ||
          artifact.status !== "complete" || !hash(artifact.hash)) return false;
      const base = "source/account/" + artifact.kind.replaceAll("_", "-");
      if (artifact.currentPath !== base + ".json" || artifact.revisionPath !== base + "-" + artifact.hash + ".json") return false;
      const text = await reader.text(artifact.currentPath);
      if (text === undefined || await sha256Hex(text) !== artifact.hash ||
          !await reader.matches(artifact.revisionPath, artifact.hash)) return false;
      const value: unknown = JSON.parse(text);
      if (artifact.kind === "session_metadata" && (!isJsonObject(value) || value.provider !== "chatgpt-web" ||
          value.workspaceFingerprint !== workspace || value.capturedAt !== manifest.capturedAt)) return false;
    }
    return expected.size === 0;
  } catch { return false; }
}

export function safeProjectId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(value) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(value);
}

export async function validateProjectEvidence(reader: AuxiliaryEvidenceReader, project: unknown): Promise<boolean> {
  try {
    if (!isJsonObject(project) || !safeProjectId(project.projectId) || !hash(project.rawHash) || !Array.isArray(project.files)) return false;
    const base = "projects/" + project.projectId;
    const marker = await object(reader, base + "/complete.json");
    const metadata = await object(reader, base + "/metadata.json");
    if (marker.schemaVersion !== 1 || marker.provider !== "chatgpt-web" || marker.projectId !== project.projectId ||
        marker.projectRawHash !== project.rawHash || !hash(marker.assetsHash) || canonical(metadata) !== canonical(project)) return false;
    const text = await reader.text(base + "/assets.json");
    if (text === undefined || await sha256Hex(text) !== marker.assetsHash) return false;
    const index: unknown = JSON.parse(text);
    if (!isJsonObject(index) || index.schemaVersion !== 1 || index.projectId !== project.projectId ||
        index.status !== marker.status || !Array.isArray(index.assets)) return false;
    if (index.status === "not_requested") return index.assets.length === 0;
    if (index.status !== "complete") return false;
    const expected = new Map<string, string>();
    for (const file of project.files) {
      if (!isJsonObject(file) || typeof file.logicalId !== "string" || typeof file.providerId !== "string" || expected.has(file.logicalId)) return false;
      expected.set(file.logicalId, file.providerId);
    }
    for (const asset of index.assets) {
      if (!isJsonObject(asset) || typeof asset.logicalId !== "string" || !expected.has(asset.logicalId) ||
          asset.providerId !== expected.get(asset.logicalId) || asset.sourceMessageId !== null || asset.status !== "complete" ||
          !hash(asset.sha256) || typeof asset.relativePath !== "string" ||
          typeof asset.byteSize !== "number" || !Number.isSafeInteger(asset.byteSize) || asset.byteSize <= 0) return false;
      expected.delete(asset.logicalId);
      const name = asset.relativePath.replace(/^\.\.\/\.\.\//, "");
      if (!/^assets\/[a-f0-9]{64}\.[a-z0-9]+$/.test(name) || !name.startsWith("assets/" + asset.sha256 + ".") ||
          !await reader.matches(name, asset.sha256, asset.byteSize)) return false;
    }
    return expected.size === 0;
  } catch { return false; }
}

export function filesystemEvidence(filesystem: ArchiveFileSystem): AuxiliaryEvidenceReader {
  return {
    text: path => filesystem.readText(path),
    matches: async (path, digest, bytes) => {
      try {
        const hash = new IncrementalSha256();
        let size = 0;
        for await (const chunk of filesystem.readByteChunks(path)) {
          hash.update(chunk);
          size += chunk.byteLength;
        }
        return hash.digestHex() === digest && (bytes === undefined || size === bytes);
      } catch { return false; }
    },
  };
}
