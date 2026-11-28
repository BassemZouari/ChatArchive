import { describe, expect, it } from "vitest";
import { graphFindings } from "../../src/chatgpt/capture";
import { parseConversationDetail } from "../../src/chatgpt/envelopes";
import { conversationDetail } from "../fixtures/chatgpt";

describe("conversation invariants", () => {
  it("requires reciprocal and unique edges", () => {
    const graph = conversationDetail();
    graph.mapping["root-1"]!.children = [];
    expect(graphFindings(graph)).toContain("parent_not_reciprocal:user-1");
    graph.mapping["root-1"]!.children = ["user-1", "user-1"];
    expect(graphFindings(graph)).toContain("duplicate_child:root-1");
  });
  it("distinguishes missing references and contradictions", () => {
    const graph = conversationDetail();
    graph.mapping["assistant-1"]!.parent = "missing";
    expect(graphFindings(graph)).toContain("parent_missing:assistant-1");
    graph.mapping["assistant-1"]!.parent = null;
    expect(graphFindings(graph)).toContain("multiple_roots");
  });
  it("detects cycles and duplicate message IDs", () => {
    const graph = conversationDetail();
    graph.mapping["root-1"]!.parent = "assistant-1";
    graph.mapping["assistant-1"]!.children = ["root-1"];
    graph.mapping["assistant-1"]!.message!.id = graph.mapping["user-1"]!.message!.id;
    expect(graphFindings(graph)).toContain("duplicate_message_id");
    expect(graphFindings(graph).some(x => x.startsWith("cycle:"))).toBe(true);
  });
  it("accepts alternative branches without selecting them", () => {
    const graph = conversationDetail();
    graph.mapping["alternate"] = { id: "alternate", parent: "user-1", children: [], message: null };
    graph.mapping["user-1"]!.children.push("alternate");
    expect(graphFindings(graph)).toEqual([]);
  });
  it("rejects conflicting conversation identities", () => {
    expect(() => parseConversationDetail({ ...conversationDetail(), conversation_id: "other" })).toThrow();
  });
  it("rejects timezone-free or invalid calendar timestamps", () => {
    for (const value of ["2026-01-02", "2026-01-02T00:00:00", "2026-02-30T00:00:00Z"]) {
      expect(() => parseConversationDetail({ ...conversationDetail(), create_time: value })).toThrow();
    }
  });
  it("retains valid explicitly zoned timestamp semantics", () => {
    expect(parseConversationDetail({ ...conversationDetail(), create_time: "1970-01-01T01:00:01.250+01:00" }).create_time).toBe(1.25);
  });
});
