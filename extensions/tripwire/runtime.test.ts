import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { ExtensionAPI, ExtensionContext, ToolCallEvent } from "@earendil-works/pi-coding-agent";
import tripwire from "./index.ts";
import { DEFAULT_CONFIG } from "./config.ts";
import { TripwireRuntime } from "./runtime.ts";
import type { ScanResult } from "./scanner.ts";
import { legacySessionId } from "./session.ts";
import type { RawListener, TripwireMarker } from "./types.ts";

const listener = (pid = 1, command = "node", port = 5173): RawListener => ({ pid, command, port, host: "127.0.0.1", protocol: "tcp" });
const bash = { toolName: "bash" } as ToolCallEvent;
function context(statuses: Array<string | undefined>, id = "current", file?: string): ExtensionContext {
  return {
    cwd: "/repo", hasUI: true,
    sessionManager: { getSessionId: () => id, getSessionFile: () => file },
    ui: { theme: { fg: (color: string, text: string) => `<${color}>${text}</${color}>` },
      setStatus: (_key: string, value: string | undefined) => statuses.push(value) },
  } as unknown as ExtensionContext;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for runtime");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
function setup(t: TestContext, options: ConstructorParameters<typeof TripwireRuntime>[0] = {}) {
  const statuses: Array<string | undefined> = [];
  const data = { result: { status: "complete", listeners: [listener()] } as ScanResult, scans: 0, now: 0 };
  const runtime = new TripwireRuntime({
    config: { ...DEFAULT_CONFIG, refreshMs: 60_000, refreshDebounceMs: 1 },
    scanner: { async scan() { data.scans++; return data.result; } },
    readMarkers: async () => new Map([[1, { session: "current" }]]),
    readCwds: async () => new Map(), now: () => data.now,
    ...options,
  });
  t.after(() => runtime.stop());
  const ctx = context(statuses);
  const refresh = async () => {
    const count = statuses.length;
    runtime.onToolCall(bash);
    await waitFor(() => statuses.length > count);
  };
  return { runtime, statuses, data, ctx, refresh };
}

test("extension factory only wires lifecycle events; it never replaces tools", () => {
  const events: string[] = [];
  tripwire({ on: (event: string) => events.push(event) } as unknown as ExtensionAPI);
  assert.deepEqual(events, ["session_start", "tool_call", "tool_result", "session_shutdown"]);
});

test("no UI means no scanning or status calls", async (t) => {
  const { runtime, statuses, data, ctx } = setup(t);
  runtime.start({ ...ctx, hasUI: false });
  runtime.onToolCall(bash);
  runtime.stop();
  assert.equal(data.scans, 0);
  assert.deepEqual(statuses, []);
});

test("renders all tiers, deduplicates agent-first, and only reads local/unattributed metadata", async (t) => {
  let markerPids: number[] = [];
  let cwdPids: number[] = [];
  const { runtime, statuses, data, ctx } = setup(t, {
    readMarkers: async (pids) => { markerPids = pids; return new Map([[1, { session: "current" }]]); },
    readCwds: async (pids) => { cwdPids = pids; return new Map([[2, "/repo/app"], [4, "/repo"]]); },
  });
  data.result.listeners = [listener(), listener(2, "custom", 9000), listener(3, "python3.13", 8000), listener(4), { ...listener(5), host: "192.168.1.1" }];
  runtime.start(ctx);
  await waitFor(() => statuses.length === 1);
  assert.deepEqual(markerPids, [1, 2, 3, 4]);
  assert.deepEqual(cwdPids, [2, 3, 4]);
  assert.equal(statuses[0], "<accent>node:5173</accent> <dim>custom:9000</dim> <dim>python:8000</dim>");
});

test("metadata failures fail closed on accent but still permit external relevance", async (t) => {
  const fail = async () => { throw new Error("permission denied"); };
  const { runtime, statuses, ctx } = setup(t, { readMarkers: fail, readCwds: fail });
  runtime.start(ctx);
  await waitFor(() => statuses.length === 1);
  assert.equal(statuses[0], "<dim>node:5173</dim>");
});

test("failed or partial empty scans retain recent inventory, complete empty clears it", async (t) => {
  const { runtime, statuses, data, ctx, refresh } = setup(t);
  runtime.start(ctx);
  await waitFor(() => statuses.length === 1);
  const initial = statuses[0];
  for (const status of ["failed", "unavailable", "partial"] as const) {
    data.result = { status, listeners: [] };
    await refresh();
    assert.equal(statuses.at(-1), initial);
  }
  data.result = { status: "complete", listeners: [] };
  await refresh();
  assert.equal(statuses.at(-1), undefined);
});

test("partial results add observations while unobserved entries expire", async (t) => {
  const { runtime, statuses, data, ctx, refresh } = setup(t);
  runtime.start(ctx);
  await waitFor(() => statuses.length === 1);
  data.now = 10_000;
  data.result = { status: "partial", listeners: [listener(2, "python", 8000)] };
  await refresh();
  assert.match(statuses.at(-1)!, /node:5173.*python:8000/);
  data.now = DEFAULT_CONFIG.staleAfterMs;
  await refresh();
  assert.equal(statuses.at(-1), "<dim>python:8000</dim>");
  data.now += DEFAULT_CONFIG.staleAfterMs;
  data.result = { status: "failed", listeners: [] };
  await refresh();
  assert.equal(statuses.at(-1), undefined);
});

test("a scan finishing after shutdown starts no metadata work", async (t) => {
  const scan = deferred<ScanResult>();
  let metadata = 0;
  let signal: AbortSignal | undefined;
  const { runtime, statuses, ctx } = setup(t, {
    scanner: { scan: (received) => { signal = received; return scan.promise; } },
    readMarkers: async () => { metadata++; return new Map(); },
  });
  runtime.start(ctx);
  runtime.stop();
  assert.equal(signal?.aborted, true);
  scan.resolve({ status: "complete", listeners: [listener()] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(metadata, 0);
  assert.deepEqual(statuses, [undefined]);
});

test("shutdown during marker lookup cancels it and never starts cwd lookup", async (t) => {
  const markers = deferred<Map<number, { session: string }>>();
  let signal: AbortSignal | undefined;
  let cwdReads = 0;
  const { runtime, statuses, ctx } = setup(t, {
    readMarkers: (_pids, received) => { signal = received; return markers.promise; },
    readCwds: async () => { cwdReads++; return new Map(); },
  });
  runtime.start(ctx);
  await waitFor(() => signal !== undefined);
  runtime.stop();
  assert.equal(signal?.aborted, true);
  markers.resolve(new Map());
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cwdReads, 0);
  assert.deepEqual(statuses, [undefined]);
});

test("restart is immediate even when an old scan ignores cancellation", async (t) => {
  const old = deferred<ScanResult>();
  let scans = 0;
  const { runtime, statuses, ctx } = setup(t, {
    scanner: { scan: async () => ++scans === 1 ? old.promise : { status: "complete", listeners: [listener()] } },
  });
  runtime.start(ctx);
  runtime.start(context(statuses, "new-session"));
  await waitFor(() => statuses.length === 2);
  assert.equal(statuses[1], "<dim>node:5173</dim>");
  old.resolve({ status: "complete", listeners: [listener(2, "hugo", 1313)] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(statuses.length, 2);
  assert.equal(scans, 2);
});

test("native and legacy listeners survive reload but do not leak into new sessions", async (t) => {
  const file = "/tmp/original-session.jsonl";
  const { runtime, statuses, data } = setup(t, {
    readMarkers: async () => new Map([[1, { legacySession: legacySessionId(file)! }], [2, { session: "current" }]]),
  });
  data.result.listeners = [listener(), listener(2, "hugo", 1313)];
  runtime.start(context(statuses, "current", file));
  await waitFor(() => statuses.length === 1);
  const initial = statuses[0];
  runtime.start(context(statuses, "current", file));
  await waitFor(() => statuses.length === 3);
  assert.equal(statuses[2], initial);
  runtime.start(context(statuses, "other", "/tmp/fork.jsonl"));
  await waitFor(() => statuses.length === 5);
  assert.doesNotMatch(statuses[4]!, /accent/);
});

test("refreshes serialize and coalesce bash activity during a scan", async (t) => {
  const first = deferred<ScanResult>();
  let scans = 0;
  const { runtime, statuses, ctx } = setup(t, {
    scanner: { scan: async () => ++scans === 1 ? first.promise : { status: "complete", listeners: [] } },
  });
  runtime.start(ctx);
  for (let i = 0; i < 20; i++) runtime.onToolCall(bash);
  assert.equal(scans, 1);
  first.resolve({ status: "complete", listeners: [] });
  await waitFor(() => statuses.length === 2);
  assert.equal(scans, 2);
});

test("one scan deadline covers metadata and suppresses expired updates", async (t) => {
  let signal: AbortSignal | undefined;
  const { runtime, statuses, ctx } = setup(t, {
    config: { ...DEFAULT_CONFIG, scanTimeoutMs: 20, refreshMs: 60_000 },
    readMarkers: async (_pids, received) => {
      signal = received;
      await new Promise((resolve) => setTimeout(resolve, 40));
      return new Map([[1, { session: "current" }]]);
    },
  });
  runtime.start(ctx);
  await waitFor(() => statuses.length === 1);
  assert.equal(signal?.aborted, true);
  assert.equal(statuses[0], undefined);
});

test("a never-settling scanner cannot wedge the refresh loop", async (t) => {
  let scans = 0;
  const { runtime, statuses, ctx } = setup(t, {
    config: { ...DEFAULT_CONFIG, refreshMs: 40, scanTimeoutMs: 20 },
    scanner: { async scan() { scans++; return new Promise<ScanResult>(() => {}); } },
  });
  runtime.start(ctx);
  await waitFor(() => scans >= 3);
  runtime.stop();
  assert.ok(scans >= 3, `expected repeated deadline-bounded refreshes, got ${scans}`);
});

test("a never-settling metadata read cannot wedge the refresh loop", async (t) => {
  let scans = 0;
  const { runtime, statuses, ctx } = setup(t, {
    config: { ...DEFAULT_CONFIG, refreshMs: 40, scanTimeoutMs: 20 },
    scanner: { async scan() { scans++; return { status: "complete", listeners: [listener()] }; } },
    readMarkers: async () => new Promise<Map<number, TripwireMarker>>(() => {}),
  });
  runtime.start(ctx);
  await waitFor(() => scans >= 2);
  runtime.stop();
  assert.ok(scans >= 2, `expected the deadline to unstick a pending marker read, got ${scans}`);
});

test("an already-aborted deadline still consumes a rejecting operation", async (t) => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", onUnhandled);
  t.after(() => process.removeListener("unhandledRejection", onUnhandled));
  const { runtime, statuses, ctx } = setup(t, {
    scanner: {
      scan() {
        runtime.stop(); // abort the session signal synchronously before raceDeadline runs
        return Promise.reject(new Error("boom"));
      },
    },
  });
  runtime.start(ctx);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(unhandled, [], "a rejecting operation must not surface as unhandledRejection");
});

test("shutdown during cwd lookup cancels it and never writes a status", async (t) => {
  const cwds = deferred<Map<number, string>>();
  let signal: AbortSignal | undefined;
  const { runtime, statuses, ctx } = setup(t, {
    readMarkers: async () => new Map(),
    readCwds: (_pids, received) => { signal = received; return cwds.promise; },
  });
  runtime.start(ctx);
  await waitFor(() => signal !== undefined);
  runtime.stop();
  assert.equal(signal?.aborted, true);
  cwds.resolve(new Map());
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(statuses, [undefined]);
});

test("UI errors while writing status do not break the refresh loop", async (t) => {
  let scans = 0;
  const runtime = new TripwireRuntime({
    config: { ...DEFAULT_CONFIG, refreshMs: 10 },
    scanner: { async scan() { scans++; return { status: "complete", listeners: [listener()] }; } },
    readMarkers: async () => new Map(),
    readCwds: async () => new Map(),
  });
  t.after(() => runtime.stop());
  const ctx = {
    cwd: "/repo", hasUI: true,
    sessionManager: { getSessionId: () => "current", getSessionFile: () => undefined },
    ui: { theme: { fg: () => "node:5173" }, setStatus: () => { throw new Error("UI tearing down"); } },
  } as unknown as ExtensionContext;
  runtime.start(ctx);
  await waitFor(() => scans >= 2);
  runtime.stop();
  assert.ok(scans >= 2, `UI errors must not stop refreshes, got ${scans}`);
});

test("poll timer stops idempotently and non-shell activity does not reschedule scans", async (t) => {
  const { runtime, data, statuses, ctx } = setup(t, { config: { ...DEFAULT_CONFIG, refreshMs: 10 } });
  runtime.start(ctx);
  await waitFor(() => data.scans >= 2);
  runtime.stop();
  runtime.stop();
  const count = statuses.length;
  const scans = data.scans;
  runtime.onToolCall({ toolName: "read" } as ToolCallEvent);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(data.scans, scans);
  assert.equal(statuses.length, count);
});
