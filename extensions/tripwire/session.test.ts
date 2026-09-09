import assert from "node:assert/strict";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { isCurrentSession, legacySessionId } from "./session.ts";

test("native session IDs isolate ephemeral sessions and survive reload of the same manager", () => {
  const first = SessionManager.inMemory("/repo");
  const second = SessionManager.inMemory("/repo");
  const marker = { session: first.getSessionId() };
  assert.equal(isCurrentSession(marker, first.getSessionId()), true);
  assert.equal(isCurrentSession(marker, second.getSessionId()), false);
  first.newSession();
  assert.equal(isCurrentSession(marker, first.getSessionId()), false);
});

test("legacy attribution uses only the original persistent-session hash", () => {
  assert.equal(legacySessionId(undefined), undefined);
  assert.equal(legacySessionId("/tmp/session.jsonl"), legacySessionId("/tmp/session.jsonl"));
  assert.notEqual(legacySessionId("/tmp/session.jsonl"), legacySessionId("/tmp/other.jsonl"));
  assert.equal(isCurrentSession({ legacySession: "old" }, "current", "old"), true);
  assert.equal(isCurrentSession({ legacySession: "old" }, "current"), false);
});

test("foreign or empty native markers veto legacy attribution", () => {
  for (const session of ["other", ""]) {
    assert.equal(isCurrentSession({ session, legacySession: "old" }, "current", "old"), false);
  }
  assert.equal(isCurrentSession({ session: "" }, ""), false);
  assert.equal(isCurrentSession(undefined, "current"), false);
});
