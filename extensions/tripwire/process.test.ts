import assert from "node:assert/strict";
import test from "node:test";
import { readPidBatches, runProcess } from "./process.ts";

test("PID batches are bounded, unique, valid, and include candidates beyond 64", async () => {
  const pids = Array.from({ length: 100 }, (_, i) => i + 1);
  const sizes: number[] = [];
  const result = await readPidBatches([...pids, 1, -1, 0, NaN, 1.5], async (batch) => {
    sizes.push(batch.length);
    return new Map(batch.map((pid) => [pid, `/project/${pid}`]));
  });
  assert.deepEqual(sizes, [32, 32, 32, 4]);
  assert.equal(result.size, 100);
  assert.equal(result.get(100), "/project/100");
});

test("cancellation stops further metadata batches and ignores an aborted batch", async () => {
  const controller = new AbortController();
  let batches = 0;
  const result = await readPidBatches(Array.from({ length: 100 }, (_, i) => i + 1), async (pids) => {
    batches++;
    controller.abort();
    return new Map(pids.map((pid) => [pid, "value"]));
  }, controller.signal);
  assert.equal(batches, 1);
  assert.equal(result.size, 0);
});

test("subprocess helper retains partial output and distinguishes missing/aborted tools", async () => {
  const result = await runProcess(process.execPath, ["-e", "process.stdout.write('partial');process.exitCode=1"]);
  assert.deepEqual(result, { code: 1, stdout: "partial", stderr: "" });
  assert.equal((await runProcess("/nonexistent/tripwire-test", [])).code, "ENOENT");
  assert.equal((await runProcess(process.execPath, [], AbortSignal.abort())).code, "ABORT_ERR");
});

test("subprocess helper bounds a hanging command", async () => {
  const result = await runProcess(process.execPath, ["-e", "setInterval(()=>{},1000)"], undefined, 30);
  assert.notEqual(result.code, 0);
});
