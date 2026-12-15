import fc from "fast-check";
import { mkdtemp, mkdir, readFile, rm, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { zipSync, strToU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { importOfficial, importPionxzh, recordPath, strictJson, verifyOfficial } from "../../src/offline/importer";
import { copySources, LIMITS } from "../../src/offline/source";
import { conversationDetail } from "../fixtures/chatgpt";
import { legacyColonRootSource, legacyColonRootManifest } from "../fixtures/official-colon-root-legacy";

async function fixture(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), "chatarchive-offline-"));
  try { await run(root); } finally { await rm(root, { recursive: true, force: true }); }
}
async function directory(root: string, data: unknown, name = "conversations.json") {
  const source = path.join(root, "input");
  await mkdir(source, { recursive: true });
  await writeFile(path.join(source, name), JSON.stringify(data));
  return source;
}
describe("official offline snapshots", () => {
  it("accepts contiguous zero-based official export shards but detects a missing shard", async () => fixture(async root => {
    const source = await directory(root, [conversationDetail()], "conversations-000.json");
    await writeFile(path.join(source, "conversations-001.json"), JSON.stringify([conversationDetail({ id: "second" })]));
    const result = await importOfficial(source, path.join(root, "zero-based"));
    expect(result.manifest.sourceWarnings).toEqual([]);
    expect(result.manifest.counts.valid).toBe(2);
    await writeFile(path.join(source, "conversations-003.json"), "[]");
    expect((await importOfficial(source, path.join(root, "gap"))).manifest.sourceWarnings).toContain("numbered_file_sequence_gap");
  }));

  it("reconstructs absent child edges in parent-only official graphs while preserving source bytes", async () => fixture(async root => {
    const raw = conversationDetail();
    const mapping = Object.fromEntries(Object.entries(raw.mapping).map(([id, { children, ...node }]) => [id, node]));
    const source = await directory(root, [{ ...raw, mapping }]);
    const output = path.join(root, "snapshot");
    const result = await importOfficial(source, output);
    expect(result.manifest.counts.valid).toBe(1);
    expect(result.manifest.records[0]?.findings).toContain("children_derived_from_parent");
    expect(result.manifest.projectionRules).toBeUndefined();
    expect(await readFile(path.join(output, "source", "conversations.json"))).toEqual(await readFile(path.join(source, "conversations.json")));
    expect(await verifyOfficial(output)).toEqual(result.manifest);
  }));

  it("verifies and reuses an exact historical partial snapshot without changing its projection", async () => fixture(async root => {
    const source = path.join(root, "input");
    const legacy = path.join(root, "legacy");
    await mkdir(source);
    await writeFile(path.join(source, "conversations.json"), legacyColonRootSource);
    await mkdir(path.join(legacy, "source"), { recursive: true });
    await mkdir(path.join(legacy, "records"));
    await writeFile(path.join(legacy, "source", "conversations.json"), legacyColonRootSource);
    await writeFile(path.join(legacy, "archive.json"), legacyColonRootManifest);
    const old = JSON.parse(legacyColonRootManifest);
    expect(await verifyOfficial(legacy)).toEqual(old);
    expect(await importOfficial(source, legacy)).toEqual({ manifest: old, unchanged: true });
    expect(await readFile(path.join(legacy, "archive.json"), "utf8")).toBe(legacyColonRootManifest);
    expect(await readdir(path.join(legacy, "records"))).toEqual([]);

    const repaired = path.join(root, "repaired");
    const latest = await importOfficial(source, repaired);
    expect(latest.manifest.counts.valid).toBe(1);
    expect(latest.manifest.projectionRules).toBe("official-colon-null-root-v1");
    expect(latest.manifest.snapshotId).toBe(old.snapshotId);
    expect(await verifyOfficial(repaired)).toEqual(latest.manifest);
    expect(await importOfficial(source, repaired)).toEqual({ manifest: latest.manifest, unchanged: true });

    // A rules marker selects reconstruction, not trust in a stored manifest.
    const marker = path.join(repaired, "archive.json");
    const original = await readFile(marker, "utf8");
    const unknown = { ...latest.manifest, projectionRules: "unknown-rules" };
    await writeFile(marker, JSON.stringify(unknown));
    await expect(verifyOfficial(repaired)).rejects.toThrow("Unsupported existing archive projection rules");
    const { projectionRules: _rules, ...unmarked } = latest.manifest;
    await writeFile(marker, JSON.stringify(unmarked));
    await expect(verifyOfficial(repaired)).rejects.toThrow("Existing snapshot differs or is damaged");
    await writeFile(marker, original);
    await writeFile(path.join(legacy, "records", "unexpected.json"), "{}");
    await expect(verifyOfficial(legacy)).rejects.toThrow("Existing snapshot differs or is damaged");
    await expect(importOfficial(source, legacy)).rejects.toThrow("Existing snapshot differs or is damaged");
  }));

  it("preserves colon-delimited null roots only for official parent-only graphs", async () => fixture(async root => {
    const raw = conversationDetail();
    const variant = (rootId: string, change?: (m: Record<string, Record<string, unknown>>) => void) => {
      const mapping = Object.fromEntries(Object.entries(raw.mapping).map(([id, { children: _children, ...node }]) => [id === "root-1" ? rootId : id, { ...node, id: id === "root-1" ? rootId : id, parent: node.parent === "root-1" ? rootId : node.parent }])) as Record<string, Record<string, unknown>>;
      change?.(mapping);
      return { ...raw, mapping };
    };
    const source = await directory(root, [variant("root:synthetic")]);
    const output = path.join(root, "accepted");
    const result = await importOfficial(source, output);
    expect(result.manifest.counts.valid).toBe(1);
    expect(result.manifest.conversationStatus).toBe("source_reconciled");
    expect(result.manifest.projectionRules).toBe("official-colon-null-root-v1");
    expect(result.manifest.records[0]?.findings).toContain("children_derived_from_parent");
    expect(await readFile(path.join(output, "source", "conversations.json"))).toEqual(await readFile(path.join(source, "conversations.json")));
    const projection = JSON.parse(await readFile(path.join(output, recordPath("conversation-1")), "utf8"));
    expect(projection.rootNodeIds).toEqual(["root:synthetic"]);
    expect(projection.currentNodeId).toBe(raw.current_node);
    expect(await verifyOfficial(output)).toEqual(result.manifest);
    const boundary = await importOfficial(await directory(path.join(root, "boundary"), [variant("root:" + "a".repeat(251))]), path.join(root, "boundary-snapshot"));
    expect(boundary.manifest.counts.valid).toBe(1);
    expect(boundary.manifest.projectionRules).toBe("official-colon-null-root-v1");

    const invalid = {
      slash: variant("root:/escape"),
      emptySegment: variant("root::synthetic"),
      long: variant("root:" + "a".repeat(252)),
      keyMismatch: variant("root:synthetic", m => { m["root:synthetic"]!.id = "different:root"; }),
      nonRoot: variant("root-safe", m => { m["user:1"] = { ...m["user-1"]!, id: "user:1" }; delete m["user-1"]; m["assistant-1"]!.parent = "user:1"; }),
      nullMessageNonRoot: variant("root:synthetic", m => { m["null:child"] = { id: "null:child", parent: "root:synthetic", message: null }; }),
      messageRoot: variant("root:synthetic", m => { m["root:synthetic"]!.message = m["user-1"]!.message; }),
      mixed: variant("root:synthetic", m => { m["root:synthetic"]!.children = ["user-1"]; }),
      explicit: variant("root:synthetic", m => { m["root:synthetic"]!.children = ["user-1"]; m["user-1"]!.children = ["assistant-1"]; m["assistant-1"]!.children = []; }),
    };
    for (const [label, record] of Object.entries(invalid)) {
      const p = await directory(path.join(root, label), [record]);
      const rejected = await importOfficial(p, path.join(root, label + "-snapshot"));
      expect(rejected.manifest.records[0]?.status, label).toBe("invalid");
      expect(rejected.manifest.records[0]?.findings, label).toContain("invalid_record_envelope");
    }
    const twoRoots = variant("root:synthetic", m => { m["other:root"] = { id: "other:root", parent: null, message: null }; });
    const multiple = await importOfficial(await directory(path.join(root, "two-roots"), [twoRoots]), path.join(root, "two-roots-snapshot"));
    expect(multiple.manifest.records[0]?.status).toBe("invalid");
    expect(multiple.manifest.records[0]?.findings).toContain("multiple_roots");
    const thirdParty = path.join(root, "third-party");
    await mkdir(thirdParty);
    await writeFile(path.join(thirdParty, "conversation.json"), JSON.stringify(invalid.explicit));
    const other = await importPionxzh(thirdParty, path.join(root, "third-party-snapshot"));
    expect(other.manifest.records[0]?.status).toBe("invalid");
    expect(other.manifest.records[0]?.findings).toContain("invalid_record_envelope");
    expect(other.manifest.projectionRules).toBeUndefined();
  }));

  it("does not accept damaged parent-only graphs, mixed child encodings or parent-only third-party records", async () => fixture(async root => {
    const raw = conversationDetail();
    const parentOnly = (edit: (mapping: Record<string, Record<string, unknown>>) => void) => {
      const mapping = Object.fromEntries(Object.entries(raw.mapping).map(([id, { children: _children, ...node }]) => [id, { ...node }])) as Record<string, Record<string, unknown>>;
      edit(mapping);
      return { ...raw, mapping };
    };
    const cases = {
      dangling: parentOnly(m => { m["user-1"]!.parent = "missing-node"; }),
      selfParent: parentOnly(m => { m["user-1"]!.parent = "user-1"; }),
      twoRoots: parentOnly(m => { m["user-1"]!.parent = null; }),
      mixed: { ...raw, mapping: { ...raw.mapping, "assistant-1": parentOnly(() => undefined).mapping["assistant-1"] } },
    };
    for (const [name, record] of Object.entries(cases)) {
      const result = await importOfficial(await directory(path.join(root, name), [record]), path.join(root, name + "-snapshot"));
      expect(result.manifest.counts.valid, name).toBe(0);
    }
    const source = path.join(root, "pionxzh");
    await mkdir(source);
    await writeFile(path.join(source, "conversation.json"), JSON.stringify(parentOnly(() => undefined)));
    expect((await importPionxzh(source, path.join(root, "pionxzh-snapshot"))).manifest.counts.valid).toBe(0);
  }));

  it("keeps JavaScript property enumeration order for derived sibling lists", async () => fixture(async root => {
    const raw = conversationDetail();
    const { children: _children, ...user } = raw.mapping["user-1"]!;
    const branch = (id: string) => ({ ...user, id, parent: "root-1", message: { ...user.message!, id: "message-" + id } });
    // Write literal JSON member order instead of allowing JSON.stringify to
    // pre-sort array-index keys. Non-index strings retain insertion order.
    const entries = [
      ["root-1", { id: "root-1", message: null, parent: null }],
      ["10", branch("10")], ["user-z", branch("user-z")],
      ["01", branch("01")], ["2", branch("2")],
      ["4294967295", branch("4294967295")], ["user-a", branch("user-a")],
    ] as const;
    const literalMapping = "{" + entries.map(([id,node])=>JSON.stringify(id)+":"+JSON.stringify(node)).join(",") + "}";
    const literal = JSON.stringify([{ ...raw, current_node: "user-a", mapping: null }]).replace('"mapping":null','"mapping":'+literalMapping);
    const source = path.join(root,"input");
    await mkdir(source);
    await writeFile(path.join(source,"conversations.json"),literal);
    const output = path.join(root, "snapshot");
    const result = await importOfficial(source, output);
    expect(result.manifest.counts.valid).toBe(1);
    const projection = JSON.parse(await readFile(path.join(output, recordPath("conversation-1")), "utf8"));
    expect(projection.nodes.find((node:{id:string})=>node.id==="root-1").childIds).toEqual(["2","10","user-z","01","4294967295","user-a"]);
    expect(await readFile(path.join(output,"source/conversations.json"),"utf8")).toBe(literal);
    expect(await verifyOfficial(output)).toEqual(result.manifest);
  }));

  it("imports exact source bytes, scoped IDs, branches and timestamps; reruns unchanged", async () => fixture(async root => {
    const raw = conversationDetail();
    const conversation = { ...raw, create_time: "2026-01-02T12:00:00.123456+01:00", extra: { future: true } };
    raw.mapping["alternate"] = { id: "alternate", parent: "user-1", children: [], message: null };
    raw.mapping["user-1"]!.children.push("alternate");
    const source = await directory(root, [conversation]);
    const output = path.join(root, "snapshot");
    const result = await importOfficial(source, output);
    expect(result.manifest).toMatchObject({ conversationStatus: "source_reconciled", accountCompleteness: "unknown", counts: { valid: 1 } });
    expect(await readFile(path.join(output, "source", "conversations.json"))).toEqual(await readFile(path.join(source, "conversations.json")));
    const projection = JSON.parse(await readFile(path.join(output, recordPath("conversation-1")), "utf8"));
    expect(projection).toMatchObject({ provider: "chatgpt-official-export", workspaceFingerprint: null, sourceSnapshotId: result.manifest.snapshotId, extensions: { chatgpt: { extra: { future: true } } } });
    expect(projection.nodes).toHaveLength(4);
    expect(projection.createTime).toBeCloseTo(Date.parse("2026-01-02T11:00:00Z") / 1000 + .123456, 5);
    expect((await importOfficial(source, output)).unchanged).toBe(true);
    expect(await verifyOfficial(output)).toEqual(result.manifest);
  }));
  it("accounts for all generated repeated and conflicting source identities", async () => {
    await fc.assert(fc.asyncProperty(fc.array(fc.record({ id: fc.integer({ min: 0, max: 5 }), version: fc.integer({ min: 0, max: 2 }) }), { minLength: 1, maxLength: 18 }), async rows => {
      await fixture(async root => {
        const source = await directory(root, rows.map(row => conversationDetail({ id: "fixture-" + row.id, title: "version-" + row.version })));
        const result = await importOfficial(source, path.join(root, "snapshot"));
        const groups = new Map<number, number[]>();
        for (const row of rows) groups.set(row.id, [...(groups.get(row.id) ?? []), row.version]);
        let valid = 0, duplicate = 0, conflict = 0;
        for (const versions of groups.values()) {
          if (new Set(versions).size > 1) conflict += versions.length;
          else { valid++; duplicate += versions.length - 1; }
        }
        expect(result.manifest.counts).toEqual({ valid, duplicate, conflict, invalid: 0, incomplete: 0, unsupported: 0 });
        expect(result.manifest.conversationStatus).toBe(conflict ? "partial" : "source_reconciled");
        expect(result.manifest.records).toHaveLength(rows.length);
      });
    }), { seed: 28112027, numRuns: 40 });
  }, 30000);
  it("reads ZIP and split files without extracting unrelated entries", async () => fixture(async root => {
    const input = path.join(root, "fixture.zip");
    await writeFile(input, zipSync({ "conversations-001.json": strToU8(JSON.stringify([conversationDetail()])),
      "conversations-002.json": strToU8(JSON.stringify([conversationDetail({ id: "other" })])),
      "unrelated.txt": strToU8("synthetic") }));
    const output = path.join(root, "snapshot");
    expect((await importOfficial(input, output)).manifest.counts.valid).toBe(2);
    expect((await readdir(path.join(output, "source"))).sort()).toEqual(["conversations-001.json", "conversations-002.json"]);
    expect((await verifyOfficial(output)).counts.valid).toBe(2);
  }));
  it("marks conflicts, duplicates, unsupported shapes and missing selection", async () => fixture(async root => {
    const a = conversationDetail();
    const source = await directory(root, [a, a, { ...a, title: "conflict" }, conversationDetail({ id: "no-selection", current_node: null }), { id: "unknown", mapping: [] }, null]);
    const result = await importOfficial(source, path.join(root, "snapshot"));
    expect(result.manifest.conversationStatus).toBe("partial");
    expect(result.manifest.counts).toMatchObject({ conflict: 3, incomplete: 1, unsupported: 2, valid: 0 });
  }));
  it("does not validate an identity with an oversized conflicting occurrence", async () => fixture(async root => {
    const source = await directory(root, [conversationDetail({ title: "x".repeat(LIMITS.recordBytes) }), conversationDetail()]);
    const result = await importOfficial(source, path.join(root, "snapshot"));
    expect(result.manifest.counts).toMatchObject({ conflict: 2, valid: 0 });
    expect(result.manifest.conversationStatus).toBe("partial");
  }), 30000);
  it("accounts for identical duplicates and distinguishes long, reserved and case-variant IDs", async () => fixture(async root => {
    const a = conversationDetail({ id: "A".repeat(161) + "X" });
    const b = conversationDetail({ id: "A".repeat(161) + "Y" });
    const c = conversationDetail({ id: "a".repeat(161) + "x" });
    const source = await directory(root, [a, a, b, c]);
    const output = path.join(root, "snapshot");
    expect((await importOfficial(source, output)).manifest.counts).toMatchObject({ valid: 3, duplicate: 1 });
    expect(await readdir(path.join(output, "records"))).toHaveLength(3);
    expect(recordPath("CON")).not.toEqual(recordPath("con"));
  }));
  it("preserves damaged or interrupted output and refuses schema mismatches", async () => fixture(async root => {
    const source = await directory(root, [conversationDetail()]);
    const output = path.join(root, "snapshot");
    await importOfficial(source, output);
    const record = path.join(output, recordPath("conversation-1"));
    await writeFile(record, "damaged");
    await expect(importOfficial(source, output)).rejects.toThrow("differs or is damaged");
    await expect(verifyOfficial(output)).rejects.toThrow("differs or is damaged");
    expect(await readFile(record, "utf8")).toBe("damaged");
    const interrupted = path.join(root, "interrupted");
    await mkdir(interrupted);
    await expect(importOfficial(source, interrupted)).rejects.toThrow();
    expect(await readdir(interrupted)).toEqual([]);
    await writeFile(path.join(interrupted, "archive.json"), '{"schemaVersion":999,"kind":"chatarchive-official-snapshot"}');
    await expect(importOfficial(source, interrupted)).rejects.toThrow("Unsupported existing archive schema");
  }));
  it("rejects traversal ZIPs, overlapping paths and declared oversize entries", async () => fixture(async root => {
    const input = path.join(root, "fixture.zip");
    await writeFile(input, zipSync({ "../outside.txt": strToU8("synthetic"), "conversations.json": strToU8("[]") }));
    await expect(importOfficial(input, path.join(root, "snapshot"))).rejects.toThrow();
    const source = await directory(root, []);
    await expect(importOfficial(source, path.join(source, "nested"))).rejects.toThrow("overlap");
    await expect(copySources(source, path.join(root, "limited"), { ...LIMITS, fileBytes: 1 })).rejects.toThrow("limit");
  }));
  it("marks malformed JSON and gaps; refuses mixed layouts", async () => fixture(async root => {
    const source = await directory(root, [], "conversations-003.json");
    await writeFile(path.join(source, "conversations-003.json"), '[{"id":"x","id":"y"}]');
    const result = await importOfficial(source, path.join(root, "snapshot"));
    expect(result.manifest).toMatchObject({ conversationStatus: "partial", sourceWarnings: ["numbered_file_sequence_gap"] });
    expect(result.manifest.sourceFiles[0]?.status).toBe("unsupported_or_invalid");
    await writeFile(path.join(source, "conversations.json"), "[]");
    await expect(importOfficial(source, path.join(root, "mixed"))).rejects.toThrow("Ambiguous");
  }));
  it("rejects duplicate keys, malformed syntax, nonfinite values and excessive nesting", () => {
    for (const invalid of ['{"x":1,"x":2}', "[1,]", "[1e999]", "// comment\n[]"]) expect(() => strictJson(invalid)).toThrow();
    expect(() => strictJson("[[[0]]]", 2)).toThrow();
    expect(strictJson('{"__proto__":{"safe":true}}')).toEqual(JSON.parse('{"__proto__":{"safe":true}}'));
  });
  it("does not collapse records with distinct raw numeric precision", async () => fixture(async root => {
    const source = await directory(root, []);
    const a = JSON.stringify(conversationDetail()).replace('"create_time":1700000000', '"create_time":1700000000.000000001');
    const b = a.replace("1700000000.000000001", "1700000000.000000002");
    await writeFile(path.join(source, "conversations.json"), "[" + a + "," + b + "]");
    const result = await importOfficial(source, path.join(root, "snapshot"));
    expect(result.manifest.counts.conflict).toBe(2);
    expect(result.manifest.records[0]?.recordSha256).not.toBe(result.manifest.records[1]?.recordSha256);
  }));
  it("reconciles a larger synthetic input without retaining duplicate projections", async () => fixture(async root => {
    const records = Array.from({ length: 1000 }, (_, i) => conversationDetail({ id: "fixture-" + i }));
    const source = await directory(root, records);
    const result = await importOfficial(source, path.join(root, "snapshot"));
    expect(result.manifest.counts.valid).toBe(1000);
    expect(result.manifest.records).toHaveLength(1000);
  }), 30000);
  it("refuses nested conversation files consistently for ZIP and directory inputs", async () => fixture(async root => {
    const source = await directory(root, [conversationDetail()]);
    await mkdir(path.join(source, "nested"));
    await writeFile(path.join(source, "nested", "conversations.json"), "[]");
    await expect(importOfficial(source, path.join(root, "snapshot"))).rejects.toThrow("Unsupported conversation filename");
  }));
  it("accepts a deep valid graph and verifies its deterministic projection", async () => fixture(async root => {
    const detail = conversationDetail();
    detail.mapping = {};
    for (let i = 0; i < 5000; i++) {
      const id = "node-" + i;
      detail.mapping[id] = { id, parent: i ? "node-" + (i - 1) : null, children: i < 4999 ? ["node-" + (i + 1)] : [], message: null };
    }
    detail.current_node = "node-4999";
    const source = await directory(root, [detail]);
    const output = path.join(root, "snapshot");
    expect((await importOfficial(source, output)).manifest.counts.valid).toBe(1);
    expect((await verifyOfficial(output)).counts.valid).toBe(1);
  }), 30000);
  it("does not make an unsupported or missing graph projection look selected", async () => fixture(async root => {
    const detail = conversationDetail();
    detail.current_node = "missing";
    const source = await directory(root, [detail]);
    const output = path.join(root, "snapshot");
    const result = await importOfficial(source, output);
    expect(result.manifest.counts.incomplete).toBe(1);
    const projection = JSON.parse(await readFile(path.join(output, recordPath("conversation-1")), "utf8"));
    expect(projection.messages.every((message: {selected: boolean}) => !message.selected)).toBe(true);
  }));
  it("preserves the known UTC instant and raw unknown-local-offset representation", async () => fixture(async root => {
    const source = await directory(root, [{ ...conversationDetail(), create_time: "2026-01-02T12:00:00-00:00" }]);
    const result = await importOfficial(source, path.join(root, "snapshot"));
    expect(result.manifest.counts.valid).toBe(1);
    expect(await readFile(path.join(root, "snapshot", "source", "conversations.json"), "utf8")).toContain("-00:00");
    const projection = JSON.parse(await readFile(path.join(root, "snapshot", recordPath("conversation-1")), "utf8"));
    expect(projection.createTime).toBe(Date.parse("2026-01-02T12:00:00Z") / 1000);
  }));
  it("uses locale-independent ordering for normalized node identities", async () => fixture(async root => {
    const detail = conversationDetail();
    for (const id of ["z", "Z", "_z", "a"]) {
      detail.mapping[id] = { id, parent: "root-1", children: [], message: null };
      detail.mapping["root-1"]!.children.push(id);
    }
    const source = await directory(root, [detail]);
    const output = path.join(root, "snapshot");
    await importOfficial(source, output);
    const projection = JSON.parse(await readFile(path.join(output, recordPath("conversation-1")), "utf8"));
    const ids = projection.nodes.map((node: {id: string}) => node.id);
    expect(ids).toEqual([...ids].sort());
  }));
  it("rejects a corrupt ZIP payload before writing a completion manifest", async () => fixture(async root => {
    const input = path.join(root, "fixture.zip");
    const bytes = Buffer.from(zipSync({ "conversations.json": [strToU8("[]"), { level: 0 }] }));
    const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    bytes[central + 16] = bytes[central + 16]! ^ 1;
    await writeFile(input, bytes);
    const output = path.join(root, "snapshot");
    await expect(importOfficial(input, output)).rejects.toThrow();
    expect(await readdir(output)).not.toContain("archive.json");
  }));
});
