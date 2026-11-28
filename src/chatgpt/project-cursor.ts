/** Synthetic compatibility contract, informed by community commit 986c292.
 * Interpret recorded response cursors identically in inventory and audit.
 * Does not widen the live request allowlist.
 */
export function normalizeProjectCursor(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
  if (typeof value === "string" && /^[A-Za-z0-9._~+/:=-]{1,4096}$/.test(value)) return value;
  throw new Error("Invalid recorded project cursor");
}
