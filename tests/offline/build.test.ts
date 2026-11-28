import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { OFFLINE_VERSION } from "../../src/offline/version";

const exec = promisify(execFile);
describe("offline build publication",()=>{
  it("keeps the shared CLI complete during concurrent rebuilds",async()=>{
    const build = () => exec(process.execPath,["scripts/build-offline.mjs"]);
    await build();
    const rebuilds = Array.from({length:5},()=>build());
    const readers = Array.from({length:12},async()=>{
      const result = await exec(process.execPath,["dist/offline/cli.mjs","--version"]);
      expect(result.stdout.trim()).toBe(OFFLINE_VERSION);
    });
    await Promise.all([...rebuilds,...readers]);
    expect((await exec(process.execPath,["dist/offline/cli.mjs","--version"])).stdout.trim()).toBe(OFFLINE_VERSION);
  },30000);
});
