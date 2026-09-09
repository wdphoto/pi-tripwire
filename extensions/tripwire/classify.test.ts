import assert from "node:assert/strict";
import test from "node:test";
import { classifyListeners, isUnderPath, labelForCommand } from "./classify.ts";
import type { RawListener, TripwireMarker } from "./types.ts";

const defaults = {
  sessionId: "current", projectRoot: "/repo", cwds: new Map<number, string>(),
  markers: new Map<number, TripwireMarker>(), includeProjectListeners: false, includeExternalListeners: false,
};
const listener = (pid: number, command = "custom", port = 8000): RawListener => ({ pid, command, port, host: "127.0.0.1", protocol: "tcp" });

test("labels normalize paths, case and versioned Python names", () => {
  for (const command of ["/usr/bin/python3", "Python", "python3.13", "python2.7"]) assert.equal(labelForCommand(command), "python");
  assert.equal(labelForCommand("Hugo"), "hugo");
  assert.equal(labelForCommand("python-wrapper"), "python-wrapper");
});

test("project paths require absolute segment boundaries and normalize dot segments", () => {
  for (const path of ["/repo", "/repo/site", "/repo/site/../app"]) assert.equal(isUnderPath(path, "/repo/"), true);
  for (const path of ["/repo-other", "/repo/../other", "repo/app"]) assert.equal(isUnderPath(path, "/repo"), false);
  assert.equal(isUnderPath("/repo", ""), false);
  assert.equal(isUnderPath("relative", "/"), false);
  assert.equal(isUnderPath("/repo", "/"), true);
});

test("only matching session markers prove agent attribution, never a bare Pi descendant", () => {
  const tracked = classifyListeners({
    ...defaults,
    listeners: [listener(1), listener(2), listener(3), { ...listener(4), host: "192.168.1.20" }],
    markers: new Map([[1, { session: "current" }], [2, { session: "other" }], [4, { session: "current" }]]),
  });
  assert.deepEqual(tracked.map((entry) => [entry.pid, entry.origin]), [[1, "agent"]]);
});

test("project/external relevance is independent of agent attribution", () => {
  const tracked = classifyListeners({
    ...defaults, includeProjectListeners: true, includeExternalListeners: true,
    listeners: [listener(1, "unknown", 9000), listener(2, "python3.13", 8000), listener(3, "Discord", 7000)],
    cwds: new Map([[1, "/repo/app"], [2, "/elsewhere"], [3, "/repo-other"]]),
  });
  assert.deepEqual(tracked.map((entry) => [entry.label, entry.origin]), [["unknown", "project"], ["python", "external"]]);
});

test("agent wins shared label:port duplicates in either order", () => {
  const listeners = [listener(1, "node"), listener(2, "node"), listener(3, "node", 9000)];
  for (const ordered of [listeners, [...listeners].reverse()]) {
    const tracked = classifyListeners({
      ...defaults, listeners: ordered, includeProjectListeners: true, includeExternalListeners: true,
      markers: new Map([[2, { session: "current" }]]), cwds: new Map([[1, "/repo"]]),
    });
    assert.deepEqual(tracked.map((entry) => [entry.pid, entry.origin]), [[2, "agent"], [3, "external"]]);
  }
});
