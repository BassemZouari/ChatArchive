import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { archiveContains } from "./archive-checkpoint.mjs";

function evaluate(getFile) {
  const root = { async *entries() { yield ["checkpoint.json", {kind:"file", getFile}]; } };
  const navigator = {storage:{getDirectory:async()=>root}};
  return runInNewContext("(" + archiveContains.toString() + ")('checkpoint.json')", {navigator});
}
test("transient disappearance during checkpoint polling is not a completed checkpoint", async () => {
  let first = true;
  const getFile = async () => {
    if (first) { first = false; throw new DOMException("Synthetic replacement race", "NotFoundError"); }
    return {size:1};
  };
  assert.equal(await evaluate(getFile), false);
  assert.equal(await evaluate(getFile), true);
});
test("empty checkpoint does not count; permission errors remain failures", async () => {
  assert.equal(await evaluate(async()=>({size:0})),false);
  await assert.rejects(evaluate(async()=>{throw new DOMException("Synthetic permission failure","NotAllowedError")}),{name:"NotAllowedError"});
});
