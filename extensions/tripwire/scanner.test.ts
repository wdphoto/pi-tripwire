import assert from "node:assert/strict";
import test from "node:test";
import { DefaultListenerScanner, mergeScans, type ScanResult } from "./scanner.ts";
import type { RawListener } from "./types.ts";

const listener: RawListener = { pid: 1, command: "node", host: "127.0.0.1", port: 5173, protocol: "tcp" };
const result = (status: ScanResult["status"], listeners: RawListener[] = []): ScanResult => ({ status, listeners });

test("merged inventories deduplicate identical endpoints but retain distinct owners", () => {
  const merged = mergeScans([result("complete", [listener]), result("complete", [listener, { ...listener, pid: 2 }])]);
  assert.equal(merged.status, "complete");
  assert.deepEqual(merged.listeners.map((entry) => entry.pid), [1, 2]);
});

test("missing adapters allow fallback, but failed/partial adapters prevent claiming completeness", () => {
  assert.equal(mergeScans([result("unavailable"), result("complete")]).status, "complete");
  for (const status of ["failed", "partial"] as const) {
    assert.equal(mergeScans([result(status), result("complete")]).status, "partial");
  }
  assert.equal(mergeScans([result("failed"), result("partial")]).status, "partial");
  assert.equal(mergeScans([result("failed"), result("unavailable")]).status, "failed");
  assert.equal(mergeScans([]).status, "unavailable");
});

test("scanner catches adapter exceptions and propagates cancellation", async () => {
  const signal = new AbortController().signal;
  const scanner = new DefaultListenerScanner({ scanTimeoutMs: 100 }, [
    { async scan() { throw new Error("failed"); } },
    { async scan(received) { assert.equal(received, signal); return result("complete", [listener]); } },
  ]);
  assert.deepEqual(await scanner.scan(signal), result("partial", [listener]));
});
