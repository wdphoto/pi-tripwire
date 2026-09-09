import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import {
  AgentSessionRuntime,
  ModelRuntime,
  SettingsManager,
  SessionManager,
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  type CreateAgentSessionRuntimeFactory,
} from "@earendil-works/pi-coding-agent";

// Opt-in: `npm run integration`. Uses the real Pi extension host and real local
// listeners. Never makes a model request or outbound network call, and never
// touches the user's ~/.pi; all state lives in a private temp dir and only
// owned children are started and cleaned up.
const shouldRun = process.env.TRIPWIRE_INTEGRATION === "1";
const indexPath = fileURLToPath(new URL("./index.ts", import.meta.url));

const MARKER_KEYS = [
  "PI_SESSION_ID", "PI_SESSION_FILE", "PI_PROVIDER", "PI_MODEL", "PI_REASONING_LEVEL",
  "PI_TRIPWIRE_SESSION", "PI_TRIPWIRE_ACTOR",
];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(t: TestContext, predicate: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    t.signal.throwIfAborted();
    if (predicate()) return;
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

function isAlive(child: number | ChildProcess): boolean {
  if (typeof child !== "number") return child.pid !== undefined && child.exitCode === null && child.signalCode === null;
  try { process.kill(child, 0); return true; } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

/** Bound both termination stages and verify exit; never re-signal a reaped handle's PID. */
async function terminate(child: number | ChildProcess): Promise<void> {
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    if (!isAlive(child)) return;
    try {
      if (typeof child === "number") process.kill(child, signal);
      else child.kill(signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
      throw error;
    }
    const deadline = Date.now() + 3_000;
    while (isAlive(child) && Date.now() < deadline) await sleep(20);
  }
  assert(!isAlive(child), "owned test child did not exit after SIGKILL");
}

/** Remove ownership records once, and await every cleanup even if one fails. */
async function drain(list: Array<number | ChildProcess>): Promise<void> {
  const results = await Promise.allSettled(list.splice(0).map(terminate));
  const errors = results.filter((result) => result.status === "rejected").map((result) => result.reason);
  if (errors.length) throw new AggregateError(errors, "test child cleanup failed");
}

/** Idempotent cleanup: runs once (shared promise) across finally and after hooks. */
function makeCleanup(
  base: string,
  list: Array<number | ChildProcess>,
  getRuntime: () => AgentSessionRuntime | undefined,
  ownedPidFile?: string,
): () => Promise<void> {
  let promise: Promise<void> | undefined;
  return () => {
    promise ??= (async () => {
      const errors: unknown[] = [];
      try { await getRuntime()?.dispose(); } catch (error) { errors.push(error); }
      if (ownedPidFile) {
        try {
          const pid = Number(await readFile(ownedPidFile, "utf8"));
          assert(Number.isInteger(pid) && pid > 0, "invalid owned PID file");
          if (!list.some((child) => (typeof child === "number" ? child : child.pid) === pid)) list.push(pid);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") errors.push(error);
        }
      }
      try { await drain(list); } catch (error) { errors.push(error); }
      try { await rm(base, { recursive: true, force: true }); } catch (error) { errors.push(error); }
      if (errors.length) throw new AggregateError(errors, "integration cleanup failed");
    })();
    return promise;
  };
}

/** Minimal UI spy. Tripwire reads only setStatus() and the theme. */
function uiSpy(statuses: Array<string | undefined>): ExtensionUIContext {
  return {
    setStatus: (_key: string, text: string | undefined) => statuses.push(text),
    theme: { fg: (color: string, text: string) => `<${color}>${text}</${color}>` } as never,
  } as unknown as ExtensionUIContext;
}

/** Parse the first newline-terminated port from a buffer; ignore incomplete fragments. */
function extractPort(buffer: string): number | undefined {
  const nl = buffer.indexOf("\n");
  if (nl === -1) return undefined;
  const value = Number(buffer.slice(0, nl).trim());
  return Number.isInteger(value) && value > 0 && value <= 65_535 ? value : undefined;
}

/**
 * Spawn `node -e <script>` reporting an ephemeral port, registering the child for
 * cleanup immediately. Rejects (without hanging) if the child exits or the
 * readiness bound is hit before a full port line arrives.
 */
function spawnPortReporter(script: string, cwd: string, children: Array<number | ChildProcess>): Promise<number> {
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const key of MARKER_KEYS) delete env[key];
    const proc = spawn(process.execPath, ["-e", script], { cwd, env, stdio: ["ignore", "pipe", "ignore"] });
    children.push(proc);
    let done = false;
    let buffer = "";
    let timer: NodeJS.Timeout | undefined;
    const fail = (message: string) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      reject(new Error(message));
    };
    timer = setTimeout(() => {
      try { proc.kill("SIGKILL"); } catch { /* gone */ }
      fail("listener never reported a port");
    }, 10_000);
    timer.unref?.();
    proc.stdout!.on("data", (chunk) => {
      buffer += chunk.toString();
      const port = extractPort(buffer);
      if (port !== undefined) {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(port);
        }
      } else if (buffer.indexOf("\n") !== -1) {
        fail("listener reported a non-numeric or invalid port");
      }
    });
    proc.on("error", (error) => fail(error.message));
    proc.on("exit", () => fail("listener exited before reporting a port"));
  });
}

/** An untagged listener on an ephemeral port (no native or legacy marker). */
function spareListener(cwd: string, children: Array<number | ChildProcess>): Promise<number> {
  return spawnPortReporter(
    'require("net").createServer(()=>{}).listen(0,"127.0.0.1",function(){process.stdout.write(String(this.address().port)+"\\n")})',
    cwd, children,
  );
}

test("port extraction waits for a complete newline-terminated line", () => {
  assert.equal(extractPort(""), undefined);
  assert.equal(extractPort("5"), undefined); // a fragment must not resolve a port early
  assert.equal(extractPort("51234\n"), 51234);
  assert.equal(extractPort("51234\nmore"), 51234);
  assert.equal(extractPort("junk\n"), undefined);
  assert.equal(extractPort("0\n"), undefined);
  assert.equal(extractPort("65536\n"), undefined);
});

test("port reporter rejects without hanging when the child exits without output", { skip: !shouldRun, timeout: 15_000 }, async (t) => {
  const children: Array<number | ChildProcess> = [];
  t.after(() => drain(children));
  const reporter = spawnPortReporter("process.exit(0)", process.cwd(), children);
  const started = Date.now();
  await assert.rejects(reporter, /exited before reporting/);
  assert(Date.now() - started < 9_000, "rejection must not wait for the readiness timeout");
  await drain(children);
});

test("cleanup runs once across repeated/finally/after calls", { skip: !shouldRun, timeout: 15_000 }, async (t) => {
  const base = mkdtempSync(join(tmpdir(), "tripwire-cleanup-"));
  const children: Array<number | ChildProcess> = [spawn(process.execPath, ["-e", "setTimeout(()=>{},30000)"], { stdio: "ignore" })];
  let disposes = 0;
  const runtime = { dispose: async () => { disposes++; } } as unknown as AgentSessionRuntime;
  const cleanup = makeCleanup(base, children, () => runtime);
  t.after(cleanup);
  const first = cleanup();
  const second = cleanup();
  assert.strictEqual(first, second, "cleanup must reuse a single promise");
  await first;
  await second;
  assert.equal(disposes, 1, "runtime dispose must run exactly once");
  assert.equal(existsSync(base), false, "temp base must be removed once");
  assert.equal(children.length, 0, "ownership records must be drained, not signalled twice");
});

test("cleanup recovers an unreported PID and removes temp files when disposal fails", { skip: !shouldRun, timeout: 15_000 }, async (t) => {
  const base = mkdtempSync(join(tmpdir(), "tripwire-cleanup-"));
  let child: ChildProcess | undefined;
  t.after(async () => {
    try { if (child) await terminate(child); }
    finally { await rm(base, { recursive: true, force: true }); }
  });
  child = spawn(process.execPath, ["-e", "setTimeout(()=>{},30000)"], { stdio: "ignore" });
  assert(child.pid);
  const pidFile = join(base, "owned-pid");
  writeFileSync(pidFile, String(child.pid));
  const expected = new Error("dispose fixture failure");
  const runtime = { dispose: async () => { throw expected; } } as unknown as AgentSessionRuntime;
  const cleanup = makeCleanup(base, [], () => runtime, pidFile);
  await assert.rejects(cleanup(), (error) => error instanceof AggregateError && error.errors.includes(expected));
  assert.equal(isAlive(child), false, "recovered child must be reaped");
  assert.equal(existsSync(base), false, "dispose failure must not skip temp cleanup");
});

test("cleanup escalates an owned child that ignores SIGTERM and verifies its exit", { skip: !shouldRun, timeout: 15_000 }, async (t) => {
  const children: Array<number | ChildProcess> = [];
  t.after(() => drain(children));
  await spawnPortReporter('process.on("SIGTERM",()=>{});setTimeout(()=>{},30000);process.stdout.write("12345\\n")', process.cwd(), children);
  const child = children[0]!;
  await drain(children);
  assert.equal(isAlive(child), false);
});

test(
  "real Pi host keeps bash builtin and attributes owned listeners via the native session marker",
  { skip: !shouldRun, timeout: 120_000 },
  async (t) => {
    const base = mkdtempSync(join(tmpdir(), "tripwire-integration-"));
    const children: Array<number | ChildProcess> = [];
    let runtime: AgentSessionRuntime | undefined;
    const ownedPidFile = join(base, "owned-pid");
    const cleanup = makeCleanup(base, children, () => runtime, ownedPidFile);
    t.after(cleanup);

    const statuses: Array<string | undefined> = [];
    try {
      const cwd = join(base, "cwd");
      const agentDir = join(base, "agent");
      mkdirSync(cwd);
      const shellMarker = join(base, "shell-invoked");
      const shellPath = join(base, "fakeshell");
      // Embed the marker path in the wrapper script itself (no global env mutation).
      writeFileSync(shellPath, `#!/bin/bash\necho invoked >> ${JSON.stringify(shellMarker)}\nexec /bin/bash "$@"\n`);
      chmodSync(shellPath, 0o755);
      // Isolated services: settings, models, credentials and sessions all in `base`.
      const settingsManager = SettingsManager.inMemory({ shellPath, shellCommandPrefix: "export TRIPWIRE_PREFIX=set" });
      const modelRuntime = await ModelRuntime.create({
        authPath: join(base, "auth.json"),
        modelsPath: join(base, "models.json"),
        modelsStorePath: join(base, "models-store.json"),
        refreshOnCreate: true,
        allowModelNetwork: false,
      });
      const model = modelRuntime.getModel("anthropic", "claude-opus-4-5");
      assert.ok(model, "expected offline built-in model");
      const sessionManager = SessionManager.create(cwd, join(base, "sessions"));

      const factory: CreateAgentSessionRuntimeFactory = async ({ cwd: sessionCwd, sessionManager: sm, sessionStartEvent }) => {
        const services = await createAgentSessionServices({
          cwd: sessionCwd,
          agentDir,
          settingsManager,
          modelRuntime,
          resourceLoaderOptions: {
            additionalExtensionPaths: [indexPath],
            // Disable unrelated discovery explicitly; only our index.ts loads.
            noExtensions: true,
            noSkills: true,
            noPromptTemplates: true,
            noThemes: true,
            noContextFiles: true,
          },
        });
        const result = await createAgentSessionFromServices({
          services, sessionManager: sm, model, thinkingLevel: "off",
          ...(sessionStartEvent ? { sessionStartEvent } : {}),
        });
        return { ...result, services, diagnostics: services.diagnostics };
      };
      runtime = await createAgentSessionRuntime(factory, { cwd, agentDir, sessionManager });
      runtime.setRebindSession((session) => session.bindExtensions({ uiContext: uiSpy(statuses), mode: "rpc" }));
      await runtime.session.bindExtensions({ uiContext: uiSpy(statuses), mode: "rpc" });

      const session = runtime.session;
      const sessionId = session.sessionId;
      assert(sessionId, "expected a native session id");

      // The extension must not replace the built-in bash tool.
      const bashInfo = session.getAllTools().find((tool) => tool.name === "bash");
      assert.equal(bashInfo?.sourceInfo.source, "builtin", "bash must remain a builtin tool");

      // The ACTIVE builtin from the agent runtime; its wrapper supplies the real
      // extension context when execute is called with the four documented args.
      const bashTool = session.agent.state.tools.find((tool) => tool.name === "bash");
      assert(bashTool, "bash missing from active runtime tools");
      const commandSignal = () => AbortSignal.any([t.signal, AbortSignal.timeout(20_000)]);

      // Configured shell + command prefix and all standard Pi env vars are preserved.
      const env = await bashTool.execute(
        "tripwire-env",
        { command: 'echo "PREFIX=$TRIPWIRE_PREFIX|SESSION=$PI_SESSION_ID|FILE=$PI_SESSION_FILE|PROV=$PI_PROVIDER|MOD=$PI_MODEL|REASON=$PI_REASONING_LEVEL"' },
        commandSignal(), undefined,
      );
      const envText = env.content.map((part) => (part.type === "text" ? part.text : "")).join("");
      assert.match(envText, /PREFIX=set/, "commandPrefix must be applied");
      assert.match(envText, new RegExp(`SESSION=${sessionId}`), "PI_SESSION_ID must be injected");
      assert.match(envText, new RegExp(`FILE=${session.sessionFile}`), "PI_SESSION_FILE must be injected");
      assert.match(envText, /PROV=anthropic\|MOD=claude-opus-4-5/, "provider/model context must be carried");
      assert.match(envText, /REASON=off/, "PI_REASONING_LEVEL must be injected");
      await waitFor(t, () => existsSync(shellMarker), 5_000, "custom shell to be invoked");
      assert(existsSync(shellMarker), "configured shellPath must be used");

      // Owned listener via the real bash tool (a background descendant of the
      // agent shell). Record PID before listening for failure-path cleanup. The
      // finite lifetime is a backstop if the test host itself is interrupted.
      const ownedPortFile = join(base, "owned-port");
      const ownedScript = `require("fs").writeFileSync(${JSON.stringify(ownedPidFile)},String(process.pid));const server=require("net").createServer(()=>{});setTimeout(()=>server.close(),90000).unref();server.listen(0,"127.0.0.1",function(){require("fs").writeFileSync(${JSON.stringify(ownedPortFile)},String(this.address().port)+"\\n")})`;
      const ownedResult = await bashTool.execute(
        "tripwire-own",
        { command: `node -e '${ownedScript}' >/dev/null 2>&1 & echo $!` },
        commandSignal(), undefined,
      );
      const pid = Number(ownedResult.content.map((part) => part.type === "text" ? part.text : "").join("").trim());
      if (Number.isInteger(pid) && pid > 0) children.push(pid);
      await waitFor(t, () => existsSync(ownedPortFile), 10_000, "owned listener to write its port");
      const ownedPort = extractPort(await readFile(ownedPortFile, "utf8"));
      assert(ownedPort !== undefined, "owned listener must report a valid port");

      const untaggedPort = await spareListener(cwd, children);

      // Steady-state scan: owned renders accent, untagged renders dim.
      await waitFor(
        t,
        () => {
          const latest = statuses.at(-1);
          return !!latest?.includes(`<accent>node:${ownedPort}</accent>`) && latest.includes(`<dim>node:${untaggedPort}</dim>`);
        },
        25_000,
        "accent (owned) and dim (untagged) listeners",
      );

      // Real host reload: the native marker survives, so the owned listener
      // stays accent after the extension re-binds and rescans.
      await session.reload();
      await waitFor(t, () => !!statuses.at(-1)?.includes(`<accent>node:${ownedPort}</accent>`), 15_000, "accent after real reload");

      // New session: the owned listener's native marker is now foreign, so it
      // must not render accent in the replacement session.
      await runtime.newSession();
      await waitFor(t, () => !!statuses.at(-1)?.includes(`node:${ownedPort}`), 15_000, "owned listener still visible after newSession");
      assert(!statuses.at(-1)?.includes(`<accent>node:${ownedPort}</accent>`), "owned listener must not leak accent into a new session");
      await cleanup();
      assert.equal(statuses.at(-1), undefined, "real host shutdown must clear the footer");
    } finally {
      await cleanup(); // repeat-safe; surfaces errors only after all cleanup stages
    }
  },
);
