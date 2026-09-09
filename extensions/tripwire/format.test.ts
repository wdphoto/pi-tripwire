import assert from "node:assert/strict";
import test from "node:test";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { formatFooterStatus, sanitizeFooterLabel } from "./format.ts";
import type { TrackedListener } from "./types.ts";

const theme = { fg: (color: string, text: string) => `<${color}>${text}</${color}>` };
const plainTheme = { fg: (_color: string, text: string) => text };
const config = { maxFooterItems: 5, maxLabelWidth: 24 };
const entry: TrackedListener = { pid: 1, command: "hugo", label: "hugo", host: "127.0.0.1", port: 1313, protocol: "tcp", origin: "agent" };

test("footer shows compact colored labels and clears when quiet", () => {
  assert.equal(formatFooterStatus([entry], theme, config), "<accent>hugo:1313</accent>");
  for (const origin of ["project", "external"] as const) {
    assert.equal(formatFooterStatus([{ ...entry, origin }], theme, config), "<dim>hugo:1313</dim>");
  }
  assert.equal(formatFooterStatus([], theme, config), undefined);
});

test("footer adds overflow without speculative HTTP links", () => {
  const entries = [1313, 5173, 8000].map((port) => ({ ...entry, port }));
  const status = formatFooterStatus(entries, theme, { ...config, maxFooterItems: 2 })!;
  assert.match(status, /<muted>\+1<\/muted>$/);
  assert.doesNotMatch(status, /http|\x1b\]8/);
});

test("sanitization strips C0/C1, bidi controls and line separators but keeps emoji joins", () => {
  assert.equal(sanitizeFooterLabel("\x1bnode\x07\u009b\u202e\u2066\u2028\u2029"), "node");
  assert.equal(sanitizeFooterLabel("\0\u009d"), "process");
  assert.equal(sanitizeFooterLabel("👩‍💻"), "👩‍💻");
});

test("Unicode labels respect display width and narrow-footer clipping", () => {
  for (const label of ["界".repeat(24), "👩‍💻".repeat(20), "e\u0301".repeat(40), "😀".repeat(30)]) {
    const status = formatFooterStatus([{ ...entry, label }], plainTheme, config)!;
    assert(visibleWidth(status) <= config.maxLabelWidth + ":1313".length);
    assert.doesNotMatch(status, /\p{Surrogate}/u);
    assert(visibleWidth(truncateToWidth(status, 8)) <= 8);
  }
});
