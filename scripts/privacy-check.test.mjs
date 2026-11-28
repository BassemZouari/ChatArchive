import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scanner = fileURLToPath(new URL("./privacy-check.mjs", import.meta.url));

function fixture(fn) {
  const cwd = mkdtempSync(path.join(tmpdir(), "chatarchive-privacy-"));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  const git = (...args) => execFileSync("git", args, { cwd, env, stdio: "pipe" });
  const write = (name, bytes) => {
    const filename = path.join(cwd, name);
    mkdirSync(path.dirname(filename), { recursive: true });
    writeFileSync(filename, bytes);
  };
  const scan = (...args) => spawnSync(process.execPath, [scanner, ...args], { cwd, env, encoding: "utf8" });
  try {
    git("init", "-q");
    fn({ git, write, scan });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

const syntheticValue = "gh" + "p_" + "S".repeat(36);

test("staged content is checked even when working copy is clean", () => fixture(({ git, write, scan }) => {
  write("example.txt", syntheticValue);
  git("add", "example.txt");
  write("example.txt", "clean");
  const result = scan("--staged");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /possible common API token/);
  assert.ok(!result.stderr.includes(syntheticValue));
  assert.equal(scan("--index").status, 1);
  assert.equal(scan().status, 0);
}));

test("staged clean content is independent of an unstaged dirty copy", () => fixture(({ git, write, scan }) => {
  write("example.txt", "clean");
  git("add", "example.txt");
  write("example.txt", syntheticValue);
  assert.equal(scan("--staged").status, 0);
  assert.equal(scan("--index").status, 0);
  assert.equal(scan().status, 1);
}));

test("private nested paths, environment files and archives are blocked", () => fixture(({ git, write, scan }) => {
  for (const name of ["nested/private/data.txt", ".env.local", "archive.zip"]) {
    write(name, "synthetic");
    git("add", "-f", name);
  }
  const result = scan("--staged");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Private artifact/);
  assert.ok(!result.stderr.includes("nested/private/data.txt"));
}));

test("binary and non-UTF8 inputs fail closed", () => fixture(({ git, write, scan }) => {
  write("binary.bin", Buffer.from([0, 1, 2]));
  write("invalid.txt", Buffer.from([255]));
  git("add", ".");
  const result = scan("--staged");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /could not be inspected safely/);
}));

test("deletions and example environment files are allowed", () => fixture(({ git, write, scan }) => {
  write("old.txt", "clean");
  git("add", "old.txt");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture");
  git("rm", "old.txt");
  write(".env.example", "EXAMPLE=placeholder");
  git("add", ".env.example");
  assert.equal(scan("--staged").status, 0);
  assert.equal(scan("--index").status, 0);
}));
