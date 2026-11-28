import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { openArchive } from "../../src/offline/query";
import { inspectLegacy, migrateLegacy, verifyLegacy } from "../../src/offline/legacy-migration";
import { conversationDetail } from "../fixtures/chatgpt";
import { normalizeConversation } from "../../src/chatgpt/normalize";
import { renderConversationMarkdown } from "../../src/core/markdown";
import { prettyJson } from "../../src/core/serialization";
import { hashJson, sha256Hex } from "../../src/core/hash";
import { legacyConversationBasePath } from "../../src/core/paths";
import type { InventoryConversation } from "../../src/core/types";

const workspace = "a".repeat(32);
async function fixture(run: (source: string, target: string) => Promise<void>, id = "Case") {
  const root = await mkdtemp(path.join(tmpdir(), "chatarchive-legacy-fixture-"));
  const source = path.join(root, "legacy");
  try {
    await mkdir(source);
    const write = async (name: string, text: string) => {
      const file = path.join(source, name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, text);
      return sha256Hex(text);
    };
    const listing = { id, title: "Synthetic", create_time: 1, update_time: 2 };
    const listingHash = await hashJson(listing);
    const row: InventoryConversation = {
      logicalKey: workspace + "/" + id, conversationId: id, title: "Synthetic",
      createTime: 1, updateTime: 2, memberships: [{ scope: "main" }],
      listingHashes: [listingHash], listingRecords: [listing],
    };
    const body = { items: [listing], total: 1, offset: 0, limit: 28, has_missing_conversations: false };
    const pageHash = await hashJson(body);
    await write("source/inventory/main/main/page-000001-" + pageHash + ".json", prettyJson(body));
    await write("inventory.json", prettyJson({ schemaVersion: 1, provider: "chatgpt-web", workspaceFingerprint: workspace,
      generatedAt: "2026-01-01T00:00:00Z", complete: true, conversations: [row], projects: [],
      chains: [{ chainId: "main", scope: "main", complete: true, terminationReason: "declared_total_reached", pageCount: 1, itemCount: 1, uniqueConversationCount: 1 }],
      pages: [{ scope: "main", chainId: "main", pageNumber: 1, rawResponseHash: pageHash, itemCount: 1, duplicateCount: 0, request: { offset: 0, limit: 28 }, nextCursor: null, orderedIdHash: await sha256Hex(id), terminationReason: "declared_total_reached", responseBytes: Buffer.byteLength(prettyJson(body)) }] }));
    const base = legacyConversationBasePath(id);
    const detail = conversationDetail({ id });
    const detailHash = await sha256Hex(prettyJson(detail));
    const detailPath = base + "/source/detail-" + detailHash + ".json";
    await write(detailPath, prettyJson(detail));
    const listingText = prettyJson(listing);
    await write(base + "/source/listing-" + await sha256Hex(listingText) + ".json", listingText);
    const rawMarker = { schemaVersion: 1, provider: "chatgpt-web", conversationId: id, logicalKey: row.logicalKey,
      workspaceFingerprint: workspace, listingHashes: [listingHash], detailHash, detailPath,
      batchHash: null, batchPath: null, retrievalSource: "single", completedAt: "2026-01-01T00:00:00Z" };
    const rawMarkerHash = await write(base + "/raw-complete.json", prettyJson(rawMarker));
    const normalized = normalizeConversation(detail, row, workspace);
    const normalizedHash = await write(base + "/conversation.json", prettyJson(normalized));
    const markdownHash = await write(base + "/conversation.md", renderConversationMarkdown(normalized));
    const assetsHash = await write(base + "/assets.json", prettyJson({ schemaVersion: 1, conversationId: id, status: "not_requested", assets: [] }));
    await write(base + "/metadata.json", prettyJson({ logicalKey: row.logicalKey, memberships: row.memberships,
      listingHashes: row.listingHashes, detailHash, normalizerVersion: normalized.normalizerVersion }));
    await write(base + "/complete.json", prettyJson({ schemaVersion: 1, provider: "chatgpt-web", conversationId: id,
      logicalKey: row.logicalKey, workspaceFingerprint: workspace, listingHashes: [listingHash], detailHash, rawMarkerHash,
      normalizedHash, markdownHash, assetsHash, assetStatus: "not_requested", normalizerVersion: normalized.normalizerVersion,
      completedAt: "2026-01-01T00:00:00Z" }));
    await run(source, path.join(root, "migration"));
  } finally { await rm(root, { recursive: true, force: true }); }
}

describe("legacy evidence migration", () => {
  it("queries a migrated legacy snapshot with exact raw provenance", async () => fixture(async (source, target) => {
    const plan = await inspectLegacy(source);
    await migrateLegacy(source, target, plan.planId);
    const opened = await openArchive(target);
    const rows = [];
    for await (const row of opened.records()) rows.push(row);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.conversation.conversationId).toBe("Case");
    expect(rows[0]!.originalToken("create_time", "user-1")).toBe("1700000001");
    expect(rows[0]!.provenance.sourceFile).toContain("/source/detail-");
    expect(rows[0]!.provenance.sourceSha256).toBe(rows[0]!.provenance.recordSha256);
  }));
  it("exercises the built legacy CLI through plan, migrate and verify", async () => fixture(async (source, target) => {
    execFileSync(process.execPath, ["scripts/build-offline.mjs"]);
    const run = (...args: string[]) => JSON.parse(execFileSync(process.execPath, ["dist/offline/cli.mjs", ...args], { encoding: "utf8" }));
    const plan = run("plan-legacy", source);
    expect(plan).toMatchObject({ validated: 1, unresolved: 0, conversationStatus: "source_reconciled" });
    expect(run("migrate-legacy", source, target, plan.planId)).toEqual(plan);
    expect(run("verify-legacy", target)).toEqual(plan);
    const catalog = path.join(path.dirname(target), "catalog");
    run("catalog-init", catalog);
    expect(run("catalog-register", catalog, target, "--scope", "legacy").observations).toBe(1);
    expect(run("catalog-verify", catalog).observations).toBe(1);
    expect(run("catalog-inspect", catalog, plan.planId, "Case")).toEqual(run("inspect", target, "Case"));
  }), 30000);
  it("plans read-only and preserves exact historical bytes at canonical logical identity", async () => fixture(async (source, target) => {
    const before = await readFile(path.join(source, "inventory.json"));
    const plan = await inspectLegacy(source);
    expect(plan.records).toHaveLength(1);
    expect(plan.records[0]).toMatchObject({ status: "validated", logicalKey: workspace + "/Case", sourceBase: "conversations/Case" });
    expect(plan.conversationStatus).toBe("source_reconciled");
    expect(await readFile(path.join(source, "inventory.json"))).toEqual(before);
    const migrated = await migrateLegacy(source, target, plan.planId);
    expect(migrated).toEqual(plan);
    expect(await verifyLegacy(target)).toEqual(plan);
    expect(await readFile(path.join(source, "inventory.json"))).toEqual(before);
    const entry = plan.files.find(file => file.path === "inventory.json")!;
    expect(await readFile(path.join(target, "evidence", entry.sha256))).toEqual(before);
    expect(await readdir(path.join(target, "records"))).toHaveLength(1);
    await expect(migrateLegacy(source, target, plan.planId)).rejects.toThrow();
  }));
  it("retains corrupted or unresolved evidence without promoting it to validated records", async () => fixture(async (source, target) => {
    await writeFile(path.join(source, "conversations/Case/metadata.json"), "{}");
    const plan = await inspectLegacy(source);
    expect(plan.conversationStatus).toBe("partial");
    expect(plan.records[0]?.status).toBe("unresolved");
    await migrateLegacy(source, target, plan.planId);
    expect(await verifyLegacy(target)).toEqual(plan);
    expect(await readdir(path.join(target, "records"))).toEqual([]);
  }));
  it("refuses a changed source after a dry run and never overwrites a destination", async () => fixture(async (source, target) => {
    const plan = await inspectLegacy(source);
    await writeFile(path.join(source, "extra.txt"), "changed");
    await expect(migrateLegacy(source, target, plan.planId)).rejects.toThrow("plan");
    await mkdir(target);
    await writeFile(path.join(target, "sentinel.txt"), "preserved");
    await expect(migrateLegacy(source, target, (await inspectLegacy(source)).planId)).rejects.toThrow();
    expect(await readFile(path.join(target, "sentinel.txt"), "utf8")).toBe("preserved");
  }));
  it("detects damaged migrated evidence and derived records", async () => fixture(async (source, target) => {
    const plan = await inspectLegacy(source);
    await migrateLegacy(source, target, plan.planId);
    const record = (await readdir(path.join(target, "records")))[0]!;
    await writeFile(path.join(target, "records", record), "damaged");
    await expect(verifyLegacy(target)).rejects.toThrow();
    expect(await readFile(path.join(target, "records", record), "utf8")).toBe("damaged");
  }));
  it("does not reconcile a declared page with a missing conversation directory and inventory row", async () => fixture(async (source, target) => {
    const inventory = JSON.parse(await readFile(path.join(source, "inventory.json"), "utf8"));
    inventory.conversations = [];
    await writeFile(path.join(source, "inventory.json"), prettyJson(inventory));
    await rm(path.join(source, "conversations"), { recursive: true });
    const plan = await inspectLegacy(source);
    expect(plan.conversationStatus).toBe("partial");
    expect(plan.findings).toContain("inventory_listing_set_mismatch");
    await migrateLegacy(source, target, plan.planId);
    expect(await verifyLegacy(target)).toEqual(plan);
  }));
  it("refuses a projection whose content disagrees with hashed source evidence", async () => fixture(async source => {
    const base = path.join(source, "conversations", "Case");
    const projected = JSON.parse(await readFile(path.join(base, "conversation.json"), "utf8"));
    projected.messages[0].parts[0].text = "different synthetic text";
    const text = prettyJson(projected);
    await writeFile(path.join(base, "conversation.json"), text);
    const marker = JSON.parse(await readFile(path.join(base, "complete.json"), "utf8"));
    marker.normalizedHash = await sha256Hex(text);
    await writeFile(path.join(base, "complete.json"), prettyJson(marker));
    expect((await inspectLegacy(source)).records[0]?.status).toBe("unresolved");
  }));
  it.each([
    ["page number", (inv: any) => { inv.pages[0].pageNumber = 2; }],
    ["chain page count", (inv: any) => { inv.chains[0].pageCount = 2; }],
    ["chain item count", (inv: any) => { inv.chains[0].itemCount = 2; }],
    ["ordered hash", (inv: any) => { inv.pages[0].orderedIdHash = "0".repeat(64); }],
    ["request offset", (inv: any) => { inv.pages[0].request.offset = 1; }],
    ["terminal reason", (inv: any) => { inv.pages[0].terminationReason = "cursor_exhausted"; }],
    ["duplicate chain", (inv: any) => { inv.chains.push(inv.chains[0]); }],
    ["duplicate page", (inv: any) => { inv.pages.push(inv.pages[0]); }],
    ["scope", (inv: any) => { inv.conversations[0].memberships = [{ scope: "archived" }]; }],
  ] as const)("rejects inconsistent %s evidence", async (_name, mutate) => fixture(async source => {
    const file = path.join(source, "inventory.json");
    const inventory = JSON.parse(await readFile(file, "utf8"));
    mutate(inventory);
    await writeFile(file, prettyJson(inventory));
    expect((await inspectLegacy(source)).conversationStatus).toBe("partial");
  }));
  it("validates complete account auxiliary evidence without claiming account-wide completeness", async () => fixture(async source => {
    const base = path.join(source, "source", "account");
    await mkdir(base, { recursive: true });
    const artifacts = [];
    for (const kind of ["session_metadata", "memories", "custom_instructions", "settings", "beta_features"]) {
      const content = prettyJson(kind === "session_metadata" ? { provider: "chatgpt-web", workspaceFingerprint: workspace, workspaceKind: "personal", capturedAt: "2026-01-01T00:00:00Z" } : {});
      const hash = await sha256Hex(content);
      const filename = kind.replaceAll("_", "-");
      const currentPath = "source/account/" + filename + ".json";
      const revisionPath = "source/account/" + filename + "-" + hash + ".json";
      await writeFile(path.join(source, currentPath), content);
      await writeFile(path.join(source, revisionPath), content);
      artifacts.push({ kind, status: "complete", hash, currentPath, revisionPath });
    }
    await writeFile(path.join(base, "artifacts-complete.json"), prettyJson({ schemaVersion: 1, provider: "chatgpt-web", workspaceFingerprint: workspace, capturedAt: "2026-01-01T00:00:00Z", status: "complete", artifacts }));
    const plan = await inspectLegacy(source);
    expect(plan).toMatchObject({ auxiliaryStatus: "validated", conversationStatus: "source_reconciled", accountCompleteness: "unknown" });
    await writeFile(path.join(source, artifacts[0]!.revisionPath), "damaged");
    expect(await inspectLegacy(source)).toMatchObject({ auxiliaryStatus: "unverified", conversationStatus: "partial" });
  }));

  it.each(["CON", "A".repeat(256)])("migrates historical reserved or long identifiers without guessing ownership", async id => fixture(async (source, target) => {
    const plan = await inspectLegacy(source);
    expect(plan.records[0]).toMatchObject({ logicalKey: workspace + "/" + id, status: "validated" });
    const projection = plan.records[0]!.projection!;
    expect(projection.path).toMatch(/^records\/id-[a-f0-9]{64}\.json$/);
    await migrateLegacy(source, target, plan.planId);
    expect(await verifyLegacy(target)).toEqual(plan);
  }, id));
  it("refuses symbolic-link sources and destinations, preserving linked directories", async () => fixture(async (source, target) => {
    const alias = target + "-alias";
    await symlink(source, alias, process.platform === "win32" ? "junction" : "dir");
    try {
      await expect(inspectLegacy(alias)).rejects.toThrow();
      const plan = await inspectLegacy(source);
      await expect(migrateLegacy(source, alias, plan.planId)).rejects.toThrow();
      expect(await inspectLegacy(source)).toEqual(plan);
    } finally { await rm(alias, { force: true }); }
  }));
  it("refuses source/destination overlap", async () => fixture(async source => {
    const plan = await inspectLegacy(source);
    await expect(migrateLegacy(source, path.join(source, "nested"), plan.planId)).rejects.toThrow("overlap");
  }));
});
