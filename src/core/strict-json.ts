import { visit } from "jsonc-parser";

export const JSON_LIMITS = { depth:128, jsonTokens:2_000_000, records:100_000 } as const;
export type RecordRange = { start: number; end: number };
export function strictJson(text: string, maxDepth: number = JSON_LIMITS.depth, ranges?: RecordRange[]): unknown {
  const stack: Array<Set<string> | null> = [];
  let tokens = 0;
  let recordStart = 0;
  const count = () => { if (++tokens > JSON_LIMITS.jsonTokens) throw new Error("JSON token limit exceeded"); };
  const rootArray = () => stack.length === 1 && stack[0] === null;
  const record = (start: number, end: number) => {
    if (!ranges) return;
    if (ranges.length >= JSON_LIMITS.records) throw new Error("Conversation record limit exceeded");
    ranges.push({ start, end });
  };
  const push = (entry: Set<string> | null, offset: number) => {
    count();
    if (rootArray()) recordStart = offset;
    stack.push(entry);
    if (stack.length > maxDepth) throw new Error("JSON nesting limit exceeded");
  };
  const pop = (offset: number, length: number) => {
    stack.pop();
    if (rootArray()) record(recordStart, offset + length);
  };
  visit(text, {
    onObjectBegin: offset => push(new Set(), offset),
    onArrayBegin: offset => push(null, offset),
    onObjectEnd: pop,
    onArrayEnd: pop,
    onObjectProperty: name => {
      count();
      const keys = stack.at(-1);
      if (!keys || keys.has(name)) throw new Error("Duplicate or invalid JSON member");
      keys.add(name);
    },
    onLiteralValue: (value, offset, length) => {
      count();
      if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Non-finite JSON number");
      if (rootArray()) record(offset, offset + length);
    },
    onError: () => { throw new Error("Malformed JSON"); },
  }, { disallowComments: true, allowTrailingComma: false });
  return JSON.parse(text);
}
