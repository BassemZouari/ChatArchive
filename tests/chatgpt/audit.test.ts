import { describe, expect, it, vi } from "vitest";

import { auditArchive } from "../../src/chatgpt/audit";
import { ChatGptCaptureEngine } from "../../src/chatgpt/capture-engine";
import type { ChatGptTransport, DiscoveredWorkspace } from "../../src/chatgpt/client";
import type { ChatGptOperationParameters } from "../../src/chatgpt/endpoints";
import { MemoryArchiveFileSystem } from "../../src/core/filesystem";
import { hashJson, sha256Hex } from "../../src/core/hash";
import { prettyJson } from "../../src/core/serialization";
import type { ConversationInventory, JsonValue } from "../../src/core/types";
import { BRIDGE_PROTOCOL_VERSION, type ApiSuccessResponse } from "../../src/extension/protocol";
import { conversationDetail } from "../fixtures/chatgpt";

const workspace: DiscoveredWorkspace = {
  accountId: "account-1",
  workspaceFingerprint: "a".repeat(32),
  label: "Synthetic",
  kind: "personal",
  deactivated: false,
};

describe("independent archive audit", () => {
  it("proves inventory/completion/normalized graph sets and publishes import indexes", async () => {
    const filesystem = await capturedArchive();
    const report = await auditArchive({ filesystem, extensionVersion: "0.0.0-test", now: () => new Date("2026-08-01T00:00:00.000Z") });
    expect(report).toMatchObject({
      terminalState: "complete",
      expectedConversationCount: 1,
      completeConversationCount: 1,
      partialAssetReferenceCount: 0,
    });
    expect(report.inventorySetHash).toBe(report.completionSetHash);
    expect(report.inventorySetHash).toBe(report.normalizedSetHash);
    expect(await filesystem.readText("indexes/conversations.jsonl")).toContain('"logicalKey"');
    expect(await filesystem.readText("reports/validation.md")).toContain("Terminal state: **complete**");
    expect(await filesystem.exists("archive.json")).toBe(true);
  });

  it("fails the terminal state when a derived file no longer matches its completion marker", async () => {
    const filesystem = await capturedArchive();
    await filesystem.writeTextAtomic("conversations/conversation-1/conversation.json", "{}\n");
    const report = await auditArchive({ filesystem, extensionVersion: "0.0.0-test" });
    expect(report.terminalState).toBe("incomplete");
    expect(report.findings.some((finding) => finding.code === "DERIVED_HASH_MISMATCH")).toBe(true);
  });

  it("rejects damage to metadata and referenced batch evidence", async () => {
    const filesystem = await capturedArchive();
    await filesystem.writeTextAtomic("conversations/conversation-1/metadata.json", "damaged");
    const batch = filesystem.paths().find((path) => path.includes("/source/batch-"))!;
    await filesystem.writeTextAtomic(batch, "damaged");
    const report = await auditArchive({ filesystem, extensionVersion: "0.0.0-test" });
    expect(report.terminalState).toBe("incomplete");
    expect(report.findings.map((finding) => finding.code)).toContain("RAW_BATCH_HASH_MISMATCH");
    expect(report.findings.map((finding) => finding.code)).toContain("DERIVED_HASH_MISMATCH");
  });

  it("excludes invalid conversations from the validated count and import index", async () => {
    const filesystem = await capturedArchive();
    await filesystem.writeTextAtomic("conversations/conversation-1/metadata.json", "damaged");
    const report = await auditArchive({ filesystem, extensionVersion: "0.0.0-test" });
    expect(report.completeConversationCount).toBe(0);
    expect(report.extraRetainedConversationCount).toBe(0);
    expect(await filesystem.readText("indexes/conversations.jsonl")).toBe("");
  });

  it("checks normalized message relationships even when file hashes match", async () => {
    const filesystem = await capturedArchive();
    const base = "conversations/conversation-1/";
    const projection = JSON.parse((await filesystem.readText(base + "conversation.json"))!);
    projection.messages[0].nodeId = "root-1";
    const text = prettyJson(projection);
    await filesystem.writeTextAtomic(base + "conversation.json", text);
    const marker = JSON.parse((await filesystem.readText(base + "complete.json"))!);
    marker.normalizedHash = await sha256Hex(text);
    await filesystem.writeTextAtomic(base + "complete.json", prettyJson(marker));
    const report = await auditArchive({ filesystem, extensionVersion: "0.0.0-test" });
    expect(report.terminalState).toBe("incomplete");
    expect(report.findings.some(f => f.code === "GRAPH_MESSAGE_RELATIONSHIP_MISMATCH")).toBe(true);
  });

  it("rejects a semantically inconsistent normalized projection even when its digest matches", async () => {
    const filesystem = await capturedArchive();
    const base = "conversations/conversation-1/";
    const projection = JSON.parse((await filesystem.readText(base + "conversation.json"))!);
    projection.messages[0].parts[0].text = "altered synthetic text";
    const text = prettyJson(projection);
    await filesystem.writeTextAtomic(base + "conversation.json", text);
    const marker = JSON.parse((await filesystem.readText(base + "complete.json"))!);
    marker.normalizedHash = await sha256Hex(text);
    await filesystem.writeTextAtomic(base + "complete.json", prettyJson(marker));
    const result = await auditArchive({ filesystem, extensionVersion: "fixture" });
    expect(result.completeConversationCount).toBe(0);
    expect(result.terminalState).toBe("incomplete");
  });
  it("excludes records when current inventory page evidence cannot be reconciled", async () => {
    const filesystem = await capturedArchive();
    const inventory = JSON.parse((await filesystem.readText("inventory.json"))!) as ConversationInventory;
    inventory.chains[0]!.itemCount = 2;
    await filesystem.writeTextAtomic("inventory.json", prettyJson(inventory));
    const report = await auditArchive({ filesystem, extensionVersion: "fixture" });
    expect(report.terminalState).toBe("incomplete");
    expect(report.completeConversationCount).toBe(0);
    expect(report.findings.some(f => f.code === "INVENTORY_EVIDENCE_UNVERIFIED")).toBe(true);
  });
  it("does not count duplicate inventory identities as a complete inventory", async () => {
    const filesystem = await capturedArchive();
    const inventory = JSON.parse((await filesystem.readText("inventory.json"))!);
    inventory.conversations.push(inventory.conversations[0]);
    await filesystem.writeTextAtomic("inventory.json", prettyJson(inventory));
    await expect(auditArchive({ filesystem, extensionVersion: "0.0.0-test" })).rejects.toThrow("inventory");
  });
  it("classifies malformed asset entries without throwing a TypeError", async () => {
    const filesystem = await capturedArchive();
    const base = "conversations/conversation-1/";
    const index = prettyJson({ schemaVersion: 1, conversationId: "conversation-1", status: "complete", assets: [null] });
    const marker = JSON.parse((await filesystem.readText(base + "complete.json"))!);
    marker.assetsHash = await sha256Hex(index);
    marker.assetStatus = "complete";
    await filesystem.writeTextAtomic(base + "assets.json", index);
    await filesystem.writeTextAtomic(base + "complete.json", prettyJson(marker));
    const report = await auditArchive({ filesystem, extensionVersion: "0.0.0-test" });
    expect(report.terminalState).not.toBe("complete");
    expect(report.findings.some(f => f.code.startsWith("ASSET_"))).toBe(true);
  });
  it("rebuilds the authoritative asset index instead of authenticating arbitrary index rows", async () => {
    const filesystem = await capturedArchive();
    const previous = '{"logicalKey":"unverified","logicalId":"invented"}\n';
    await filesystem.writeTextAtomic("indexes/assets.jsonl", previous);
    const report = await auditArchive({ filesystem, extensionVersion: "fixture" });
    expect(report.terminalState).toBe("complete");
    expect(await filesystem.readText("indexes/assets.jsonl")).toBe("");
    expect(report.assetsIndexHash).toBe(await sha256Hex(""));
    const recovery = filesystem.paths().find(p => p.includes("/recovery/assets.jsonl-"));
    expect(recovery).toBeDefined();
    expect(await filesystem.readText(recovery!)).toBe(previous);
  });
  it("excludes derived metadata and Markdown that disagree with verified source", async () => {
    const filesystem = await capturedArchive();
    const base = "conversations/conversation-1/";
    const marker = JSON.parse((await filesystem.readText(base + "complete.json"))!);
    const metadata = "{}";
    const markdown = "unrelated synthetic text";
    await filesystem.writeTextAtomic(base + "metadata.json", metadata);
    await filesystem.writeTextAtomic(base + "conversation.md", markdown);
    marker.metadataHash = await sha256Hex(metadata);
    marker.markdownHash = await sha256Hex(markdown);
    await filesystem.writeTextAtomic(base + "complete.json", prettyJson(marker));
    const report = await auditArchive({ filesystem, extensionVersion: "fixture" });
    expect(report.completeConversationCount).toBe(0);
    expect(report.terminalState).toBe("incomplete");
  });
  it("keeps a completed remotely absent conversation in the import index", async () => {
    const filesystem = await capturedArchive();
    const inventory = JSON.parse((await filesystem.readText("inventory.json"))!) as ConversationInventory;
    const snapshotText = prettyJson(inventory);
    const snapshotPath = "source/inventory/snapshots/inventory-" + await sha256Hex(snapshotText) + ".json";
    await filesystem.writeTextAtomic(snapshotPath, snapshotText);
    inventory.absentConversations = inventory.conversations;
    inventory.conversations = [];
    const body = { items: [], total: 0, offset: 0, limit: 28 };
    const rawResponseHash = await hashJson(body);
    await filesystem.writeTextAtomic("source/inventory/main/main/page-000001-" + rawResponseHash + ".json", prettyJson(body));
    inventory.chains = [{ chainId: "main", scope: "main", complete: true, pageCount: 1, itemCount: 0, uniqueConversationCount: 0, terminationReason: "recognized_empty_account" }];
    inventory.pages = [{ chainId: "main", scope: "main", pageNumber: 1, request: { offset: 0, limit: 28 }, nextCursor: null, itemCount: 0, responseBytes: Buffer.byteLength(prettyJson(body)), rawResponseHash, orderedIdHash: await sha256Hex(""), duplicateCount: 0, terminationReason: "recognized_empty_account" }];
    await filesystem.writeTextAtomic("inventory.json", prettyJson(inventory));
    const report = await auditArchive({ filesystem, extensionVersion: "0.0.0-test" });
    expect(report).toMatchObject({ terminalState: "complete", expectedConversationCount: 0, extraRetainedConversationCount: 1 });
    expect(await filesystem.readText("indexes/conversations.jsonl")).toContain('"absentFromCurrentInventory":true');
    await filesystem.writeTextAtomic(snapshotPath, "damaged historical evidence");
    const damaged = await auditArchive({ filesystem, extensionVersion: "fixture" });
    expect(damaged.extraRetainedConversationCount).toBe(0);
    expect(damaged.terminalState).toBe("incomplete");
  });
});

async function capturedArchive(): Promise<MemoryArchiveFileSystem> {
  const filesystem = new MemoryArchiveFileSystem();
  const listing = { id: "conversation-1", title: "Synthetic", create_time: 1, update_time: 2 };
  const listingHash = await hashJson(listing);
  const body = { items: [listing], total: 1, offset: 0, limit: 28 };
  const rawResponseHash = await hashJson(body);
  await filesystem.writeTextAtomic("source/inventory/main/main/page-000001-" + rawResponseHash + ".json", prettyJson(body));
  const inventory: ConversationInventory = {
    schemaVersion: 1,
    provider: "chatgpt-web",
    workspaceFingerprint: workspace.workspaceFingerprint,
    generatedAt: "2026-08-01T00:00:00.000Z",
    complete: true,
    chains: [{ chainId: "main", scope: "main", complete: true, terminationReason: "declared_total_reached", pageCount: 1, itemCount: 1, uniqueConversationCount: 1 }],
    pages: [{ chainId: "main", scope: "main", pageNumber: 1, request: { offset: 0, limit: 28 }, nextCursor: null, itemCount: 1, responseBytes: Buffer.byteLength(prettyJson(body)), rawResponseHash, orderedIdHash: await sha256Hex("conversation-1"), duplicateCount: 0, terminationReason: "declared_total_reached" }],
    projects: [],
    conversations: [{
      logicalKey: `${workspace.workspaceFingerprint}/conversation-1`,
      conversationId: "conversation-1",
      title: "Synthetic",
      createTime: 1,
      updateTime: 2,
      memberships: [{ scope: "main" }],
      listingHashes: [listingHash],
      listingRecords: [listing],
    }],
  };
  await filesystem.writeTextAtomic("inventory.json", prettyJson(inventory));
  await new ChatGptCaptureEngine({
    transport: fixtureTransport(),
    filesystem,
    workspace,
    runId: "audit-fixture",
    includeAssets: false,
    includeAccountArtifacts: false,
    now: () => new Date("2026-08-01T00:00:00.000Z"),
  }).run();
  return filesystem;
}

function fixtureTransport(): ChatGptTransport {
  return {
    request: vi.fn(async (operation: ChatGptOperationParameters): Promise<ApiSuccessResponse> => {
      if (operation.operation !== "conversation_batch") throw new Error(`unexpected ${operation.operation}`);
      const body: JsonValue = [conversationDetail() as unknown as JsonValue];
      return {
        requestId: "request",
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        ok: true,
        status: 200,
        body,
        responseBytes: JSON.stringify(body).length,
        correlationId: "correlation",
      };
    }),
  };
}
