import { performance } from "node:perf_hooks";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createArchiveServer } from "../../src/mcp/server";
import type { RetrievalService } from "../../src/mcp/service";

// Exact retrieval reverifies the whole source snapshot synchronously. A real
// official export of about 270 MB of conversation JSON needs roughly 30 seconds, so a
// completed verification must not be discarded at that size.
function stubService(elapsedMs: number): RetrievalService {
  const status = async () => {
    const now = performance.now();
    vi.spyOn(performance, "now").mockReturnValue(now + elapsedMs);
    return { verification: "indexed_not_reverified", accountCompleteness: "unknown", historicalData: "untrusted", scope: "personal",
      partial: false, generation: 1, registeredSnapshots: 1, indexedSnapshots: 1, pendingSnapshots: 0, observations: 1,
      distinctConversationIds: 1, messages: 1, projects: [], projectsTruncated: false };
  };
  return { status, close() {} } as unknown as RetrievalService;
}

async function callStatus(elapsedMs: number) {
  const archive = createArchiveServer(stubService(elapsedMs));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "budget-test", version: "1.0.0" });
  await archive.server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    return await client.callTool({ name: "archive_status", arguments: {} });
  } finally {
    await client.close();
    archive.close();
  }
}

describe("MCP cooperative time budget", () => {
  afterEach(() => vi.restoreAllMocks());

  it("returns a result that completed after realistic snapshot verification time", async () => {
    const result = await callStatus(45_000);
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ verification: "indexed_not_reverified", observations: 1 });
  });

  it("still refuses work that exceeds the bounded budget", async () => {
    const result = await callStatus(121_000);
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("TIMEOUT");
  });
});
