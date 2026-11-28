import { describe, expect, it } from "vitest";
import { conversationBasePath } from "../../src/core/paths";

describe("conversation path identities", () => {
  it("keeps ordinary existing identifiers compatible", () => {
    expect(conversationBasePath("conversation-1")).toBe("conversations/conversation-1");
  });
  it("distinguishes long and case-variant identifiers on case-insensitive filesystems", () => {
    const ids = ["a".repeat(200)+"1", "a".repeat(200)+"2", "Case", "case", "con", "_con"];
    const paths = ids.map((id) => conversationBasePath(id).toLowerCase());
    expect(new Set(paths).size).toBe(ids.length);
    expect(paths.every((path) => path.length < 125)).toBe(true);
  });
});
