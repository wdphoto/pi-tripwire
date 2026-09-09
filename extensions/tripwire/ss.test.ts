import assert from "node:assert/strict";
import test from "node:test";
import { ssResult } from "./ss.ts";

const fixture = `LISTEN 0 511 127.0.0.1:5173 0.0.0.0:* users:(("node",pid=12345,fd=23),("node",pid=12346,fd=23))
LISTEN 0 128 [::1]:8000 [::]:* users:(("python3",pid=12347,fd=3))
LISTEN 0 4096 *:1313 *:* users:(("hugo",pid=12348,fd=7))
`;

test("ss parses every owner of a shared socket", () => {
  const result = ssResult({ code: 0, stdout: fixture, stderr: "" });
  assert.equal(result.status, "complete");
  assert.deepEqual(result.listeners.map((entry) => [entry.pid, entry.host, entry.port]), [
    [12345, "127.0.0.1", 5173], [12346, "127.0.0.1", 5173], [12347, "::1", 8000], [12348, "*", 1313],
  ]);
});

test("ss missing ownership is a partial inventory, not a successful empty one", () => {
  const result = ssResult({ code: 0, stdout: "LISTEN 0 128 127.0.0.1:8000 0.0.0.0:*\n", stderr: "" });
  assert.deepEqual(result, { listeners: [], status: "partial" });
  assert.equal(ssResult({ code: 0, stdout: "", stderr: "" }).status, "complete");
});

test("ss retains valid owners but marks a row partial on malformed/truncated owner text", () => {
  const head = "LISTEN 0 511 127.0.0.1:5173 0.0.0.0:* users:(";
  for (const tail of [
    '("node",pid=101,fd=3),("gone",pid=oops,fd=4))',
    '("node",pid=101,fd=3),("gone",pid=202,fd= ',
  ]) {
    const result = ssResult({ code: 0, stdout: head + tail + "\n", stderr: "" });
    assert.equal(result.status, "partial", JSON.stringify(tail));
    assert.deepEqual(result.listeners.map((entry) => [entry.pid, entry.port]), [[101, 5173]]);
  }
});

test("ss accepts trailing whitespace after the users wrapper", () => {
  const padded = 'LISTEN 0 128 [::1]:8001 [::]:* users:(("node",pid=12349,fd=3))' + "   " + "\n";
  const result = ssResult({ code: 0, stdout: fixture + padded, stderr: "" });
  assert.equal(result.status, "complete");
  assert.equal(result.listeners.length, 5);
});

test("ss is partial for a missing wrapper, missing close, or missing separator", () => {
  const head = "LISTEN 0 511 127.0.0.1:5173 0.0.0.0:* ";
  const invalid = [
    head + `(("node",pid=101,fd=3),("node",pid=202,fd=4))`, // no `users:` label
    head + `users:(("node",pid=101,fd=3),("node",pid=202,fd=4`, // missing closing paren
    head + `users:(("node",pid=101,fd=3)("node",pid=202,fd=4))`, // missing separator
  ];
  for (const row of invalid) {
    const result = ssResult({ code: 0, stdout: row + "\n", stderr: "" });
    assert.equal(result.status, "partial", row);
  }
});

test("ss rejects malformed ports and retains partial output on failure", () => {
  assert.equal(ssResult({ code: 0, stdout: fixture.replace(":5173", ":5173junk"), stderr: "" }).status, "partial");
  assert.equal(ssResult({ code: 1, stdout: fixture, stderr: "permission denied" }).listeners.length, 4);
  assert.equal(ssResult({ code: "ENOENT", stdout: "", stderr: "" }).status, "unavailable");
});
