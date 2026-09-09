import assert from "node:assert/strict";
import test from "node:test";
import { parsePsMarkers, parseTripwireEnvText } from "./env.ts";

test("reads native Pi markers and supports legacy agent markers", () => {
  assert.deepEqual(parseTripwireEnvText("A=1\0PI_SESSION_ID=current\0"), { session: "current" });
  assert.deepEqual(parseTripwireEnvText("PI_TRIPWIRE_SESSION=old\0PI_TRIPWIRE_ACTOR=agent\0"), { legacySession: "old" });
  assert.deepEqual(parseTripwireEnvText("PI_TRIPWIRE_SESSION=old\0PI_TRIPWIRE_ACTOR=user\0"), {});
});

test("native markers override legacy markers, including explicit empty/foreign IDs", () => {
  assert.deepEqual(parseTripwireEnvText("PI_SESSION_ID=other\0PI_TRIPWIRE_SESSION=old\0PI_TRIPWIRE_ACTOR=agent\0"), { session: "other" });
  assert.deepEqual(parseTripwireEnvText("PI_SESSION_ID=\0PI_TRIPWIRE_SESSION=old\0PI_TRIPWIRE_ACTOR=agent\0"), { session: "" });
  assert.deepEqual(parseTripwireEnvText("PI_SESSION_ID=a\0PI_SESSION_ID=b\0"), { session: "" });
});

test("NUL parsing does not mistake environment values for marker keys", () => {
  assert.deepEqual(parseTripwireEnvText("NOTE=hello PI_SESSION_ID=current\0"), {});
});

test("ps parsing removes argv before examining the environment", () => {
  const plain = " 11 node app.js PI_SESSION_ID=fake\n 12 python app.py\n";
  const env = " 11 node app.js PI_SESSION_ID=fake PATH=/usr/bin\n 12 python app.py PATH=/bin PI_SESSION_ID=current\n";
  assert.deepEqual([...parsePsMarkers(env, plain)], [[11, {}], [12, { session: "current" }]]);
});

test("ps parsing fails closed on disappearing or changed processes", () => {
  assert.deepEqual([...parsePsMarkers("11 new-title PI_SESSION_ID=current\n12 gone PI_SESSION_ID=current\n", "11 old-title\n")], []);
});
