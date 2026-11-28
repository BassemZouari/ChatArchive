import type { ArchiveFileSystem } from "./filesystem";
import { sha256Hex } from "./hash";

export async function preserveAndWrite(filesystem: ArchiveFileSystem, path: string, content: string): Promise<void> {
  const previous = await filesystem.readBytes(path);
  const next = new TextEncoder().encode(content);
  if (previous !== undefined) {
    const hash = await sha256Hex(previous);
    if (hash === await sha256Hex(next)) return;
    const base = path.slice(0, path.lastIndexOf("/"));
    const name = path.slice(path.lastIndexOf("/") + 1);
    const recoveryPath = base + "/source/recovery/" + name + "-" + hash + ".bin";
    const existing = await filesystem.readBytes(recoveryPath);
    if (existing !== undefined && await sha256Hex(existing) !== hash) throw new Error("Recovery evidence hash mismatch.");
    if (existing === undefined) await filesystem.writeBytesAtomic(recoveryPath, previous);
  }
  await filesystem.writeTextAtomic(path, content);
}
