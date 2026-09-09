import assert from "node:assert/strict";
import test from "node:test";
import { lsofResult, parseLsofListeners } from "./lsof.ts";

const fixture = "p12345\nchugo\nf10\nn127.0.0.1:1313\np12346\ncdevelopment-server\nf20\nn*:5173\nf21\nn[::1]:5173\np12347\ncPython3.13\nf5\nn[::1]:8000\n";

test("lsof field output preserves long command names and multiple sockets", () => {
  assert.deepEqual(parseLsofListeners(fixture).map((entry) => [entry.pid, entry.command, entry.host, entry.port]), [
    [12345, "hugo", "127.0.0.1", 1313], [12346, "development-server", "*", 5173],
    [12346, "development-server", "::1", 5173], [12347, "Python3.13", "::1", 8000],
  ]);
});

test("lsof skips malformed or incomplete process records", () => {
  assert.deepEqual(parseLsofListeners("p1junk\ncnode\nn127.0.0.1:80\np2\nn127.0.0.1:90\np3\ncnode\nnjunk\n"), []);
});

test("lsof distinguishes complete empty, missing tools, failures, and partial stdout", () => {
  for (const code of [0, 1]) assert.equal(lsofResult({ code, stdout: "", stderr: "" }).status, "complete");
  assert.equal(lsofResult({ code: "ENOENT", stdout: "", stderr: "" }).status, "unavailable");
  assert.equal(lsofResult({ code: 1, stdout: "", stderr: "permission denied" }).status, "failed");
  const partial = lsofResult({ code: 1, stdout: fixture, stderr: "process vanished" });
  assert.equal(partial.status, "partial");
  assert.equal(partial.listeners.length, 4);
  assert.equal(lsofResult({ code: 0, stdout: "p1\ncnode\nnunrecognized\n", stderr: "" }).status, "partial");
});

test("lsof rejects nonempty unrecognized or address-less output as partial, not complete", () => {
  // Alien/malformed stdout must never be mistaken for a complete empty inventory.
  for (const stdout of ["unsupported output\n", "p1\ncnode\n", "p1\ncnode\nnunrecognized\n", "\u0000binary\n"]) {
    assert.equal(lsofResult({ code: 0, stdout, stderr: "" }).status, "partial", JSON.stringify(stdout));
  }
});

test("lsof reports a healthy multi-record, multi-socket inventory as complete", () => {
  const result = lsofResult({ code: 0, stdout: fixture, stderr: "" });
  assert.equal(result.status, "complete");
  assert.equal(result.listeners.length, 4);
});

test("lsof keeps good listeners but marks a good record with an incomplete tail as partial", () => {
  const good = "p101\ncnode\nf1\nn127.0.0.1:5173\n";
  for (const tail of ["p202\nccustom\nf2\n", "f2\n", "pbad\nccustom\n"]) {
    const result = lsofResult({ code: 0, stdout: good + tail, stderr: "" });
    assert.equal(result.status, "partial", JSON.stringify(tail));
    assert.deepEqual(result.listeners.map((entry) => [entry.pid, entry.port]), [[101, 5173]]);
  }
});
