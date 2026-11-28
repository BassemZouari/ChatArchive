export async function archiveContains(fragment) {
  const root = await navigator.storage.getDirectory();
  async function walk(directory, base) {
    for await (const [name, handle] of directory.entries()) {
      const relative = base + "/" + name;
      if (handle.kind === "directory") {
        if (await walk(handle, relative)) return true;
      } else if (relative.includes(fragment)) {
        const file = await handle.getFile();
        if (file.size > 0) return true;
      }
    }
    return false;
  }
  // OPFS entries can disappear during an atomic replacement. A missing
  // entry is not a checkpoint; let the bounded Playwright poll try again.
  try {
    return await walk(root, "");
  } catch (error) {
    if (error?.name === "NotFoundError") return false;
    throw error;
  }
}
