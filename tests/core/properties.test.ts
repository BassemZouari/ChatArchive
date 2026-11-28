import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { graphFindings } from "../../src/chatgpt/capture";
import { parseSourceTimestamp } from "../../src/chatgpt/timestamp";
import { toJsonValue } from "../../src/core/serialization";
import { stableStringify } from "../../src/core/json";
import { recordPath } from "../../src/offline/importer";
import { conversationDetail } from "../fixtures/chatgpt";

const settings = { seed: 28112026, numRuns: 250 };
const identifier = fc.stringMatching(/^[A-Za-z0-9_-]{1,256}$/);

describe("archive properties", () => {
  it("uses disjoint, bounded offline paths for distinct identities", () => {
    fc.assert(fc.property(fc.uniqueArray(identifier, { minLength: 2, maxLength: 20 }), ids => {
      const paths = ids.map(recordPath);
      expect(new Set(paths.map(p => p.toLowerCase())).size).toBe(ids.length);
      expect(paths.every(p => /^records\/id-[a-f0-9]{64}\.json$/.test(p))).toBe(true);
    }), settings);
  });
  it("accepts generated trees and detects removal of a reciprocal edge", () => {
    fc.assert(fc.property(fc.array(fc.nat(), { minLength: 1, maxLength: 80 }), parents => {
      const detail = conversationDetail({ mapping: {}, current_node: "node-" + parents.length });
      detail.mapping["node-0"] = { id: "node-0", parent: null, children: [], message: null };
      parents.forEach((n, index) => {
        const id = "node-" + (index + 1);
        const parent = "node-" + (n % (index + 1));
        detail.mapping[id] = { id, parent, children: [], message: null };
        detail.mapping[parent]!.children.push(id);
      });
      expect(graphFindings(detail)).toEqual([]);
      detail.mapping["node-0"]!.children = [];
      expect(graphFindings(detail)).toContain("parent_not_reciprocal:node-1");
    }), settings);
  });
  it("preserves epoch milliseconds through explicitly zoned ISO timestamps", () => {
    fc.assert(fc.property(fc.integer({ min: -2208988800000, max: 4102444800000 }), ms => {
      expect(parseSourceTimestamp(new Date(ms).toISOString())!).toBeCloseTo(ms / 1000, 6);
    }), settings);
  });
  it("serializes arbitrary JSON deterministically despite top-level key order", () => {
    fc.assert(fc.property(fc.dictionary(fc.string(), fc.jsonValue()), object => {
      const reversed = Object.fromEntries(Object.entries(object).reverse());
      expect(stableStringify(toJsonValue(object))).toBe(stableStringify(toJsonValue(reversed)));
      expect(JSON.parse(stableStringify(toJsonValue(object)))).toEqual(JSON.parse(JSON.stringify(object)));
    }), settings);
  });
});
