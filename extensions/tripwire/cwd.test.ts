import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { canonicalizeCwds, parseLsofCwdOutput } from "./cwd.ts";

test("parseLsofCwdOutput parses batched lsof field output", () => {
  const output = [
    "p41405",
    "fcwd",
    "n/",
    "p50185",
    "fcwd",
    "n/Users/illwill/Code/hugo-willduncan",
    "p60000",
    "fcwd",
    "n/path with spaces/project",
    "",
  ].join("\n");

  assert.deepEqual(
    parseLsofCwdOutput(output),
    new Map([
      [41405, "/"],
      [50185, "/Users/illwill/Code/hugo-willduncan"],
      [60000, "/path with spaces/project"],
    ]),
  );
});

test("parseLsofCwdOutput ignores non-cwd file records and malformed pids", () => {
  const output = ["p50185", "fcwd", "n/repo", "f0", "nnot-a-cwd", "pnan", "fcwd", "n/ignored", "f1", "n/also-ignored"].join(
    "\n",
  );

  assert.deepEqual(parseLsofCwdOutput(output), new Map([[50185, "/repo"]]));
});

test("parseLsofCwdOutput handles empty output", () => {
  assert.deepEqual(parseLsofCwdOutput(""), new Map());
});

test("canonicalizeCwds resolves real-path aliases and drops disappeared paths", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "tripwire-cwd-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const real = join(base, "real");
  const alias = join(base, "alias");
  await mkdir(real);
  await symlink(real, alias);
  const expected = realpathSync(real);
  const result = await canonicalizeCwds(new Map([[1, alias], [2, real], [3, join(base, "gone")]]));
  assert.deepEqual([...result.keys()].sort(), [1, 2]);
  assert.equal(result.get(1), expected);
  assert.equal(result.get(2), expected);
  assert.equal(result.get(3), undefined);
});

test("canonicalizeCwds returns nothing when already aborted", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "tripwire-cwd-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const real = join(base, "real");
  await mkdir(real);
  assert.deepEqual(await canonicalizeCwds(new Map([[1, real]]), AbortSignal.abort()), new Map());
});
