# Tripwire MAP

MAP is the single source of truth for Tripwire's current behavior, technical guardrails, and ordered work.

## Product goal

Tripwire is a read-only Pi footer observer that answers:

> What relevant localhost servers are running, and did this Pi session start them?

Labels stay compact (`hugo:1313`). Provenance is communicated by color only:

- `agent`: this Pi session's agent-spawned listener, shown in `accent`.
- `project`: listener whose process cwd is under the current project, shown in `dim`.
- `external`: known dev-like listener outside the project/session, shown in `dim`.

`project` and `external` are relevance heuristics, not proof of human ownership.

## Session checkpoint

Version 0.0.8 is published on npm and GitHub as a cleanup and correctness release. The matching `v0.0.8` tag points to release commit `800b108`; both distribution paths are verified. It removes the bash-tool replacement and Pi-wide ancestry entirely and drives all attribution from Pi's native `PI_SESSION_ID` process environment, which the real built-in agent bash/powershell injects for agent-spawned commands (user `!`/`!!` commands are not tagged by Pi, though children may inherit the environment from the parent Pi process). Configured shell/prefix and the execution context are left untouched.

The 0.0.8 release was validated locally on macOS (Node 26.8.1, installed Pi 0.84.1): 62 unit tests passed (5 opt-in integration tests skipped in the unit run), all 6 tests in the integration suite passed (bash builtin preservation, owned-listener accent + untagged dim, reload survival, new-session no-leak, shutdown clearing, port-reporter and cleanup regressions), TypeScript passed, and the production audit reported zero vulnerabilities.

Validation is now local-only. `npm run verify` is the project-owned release gate: unit tests, TypeScript checks, production dependency audit, real-host integration, `npm pack --dry-run`, and `git diff --check`. GitHub Actions is disabled and the hosted workflow has been removed; publishing remains manual.

## Current baseline

Completed:

- [x] Pi extension lifecycle with periodic and post-bash refreshes; a single idempotent timer per session.
- [x] Compact, ANSI-width-safe footer status using Pi TUI width utilities, with control-stripping and no speculative HTTP/OSC8 links.
- [x] Native `PI_SESSION_ID` marker attribution. The native marker is authoritative: a present foreign/empty `PI_SESSION_ID` vetoes legacy attribution.
- [x] Legacy `PI_TRIPWIRE_SESSION`/`PI_TRIPWIRE_ACTOR=agent` marker compatibility, derived only from the persistent session file hash, used **only** when the native marker is absent. `cwd` never participates in the marker.
- [x] No bash-tool replacement and no ancestry. `index.ts` wires only lifecycle events; it never registers or wraps tools.
- [x] Batched metadata reads: Linux NUL `/proc/<pid>/environ` and batched macOS `ps` (with/without env, argv prefix stripped); cwd via `/proc/<pid>/cwd` (Linux) and batched `lsof -a -p ... -d cwd -Fn` (macOS) with realpath canonicalization. Batches of 32 with no first-64 cap; one deadline covers the whole metadata pass.
- [x] Scanner health: `scan()` returns `{ listeners, status: complete | partial | failed | unavailable }`. `lsof` uses field output (`-Fpcfn`) and rejects malformed/nonempty-unrecognized stdout as `partial`, never `complete`. `ss` parses every owner of a shared socket.
- [x] Runtime keeps recent `partial`/`failed` observations with a 30s stale TTL, clears on a successful `complete` empty scan, and races every awaited adapter/metadata call against the session deadline so a never-settling promise cannot wedge the refresh loop.
- [x] Agent-first duplicate precedence; project/external classification independent of agent attribution.
- [x] Parser, classifier, formatter, cwd, scanner, session, env, address, process, and runtime tests.
- [x] A real Pi SDK extension-host integration test (no model calls, no outbound network, no user `~/.pi`): real builtin bash execute with Pi-supplied context, owned-listener `accent` vs untagged `dim`, real `session.reload()` survival, and new-session no-leak. `/resume`, `/fork`, and the full macOS/Linux platform matrix are not exercised by the integration test.

Known baseline limitations:

- macOS marker reads depend on best-effort `ps eww` output, where argv and environment share whitespace; parsing is explicitly best-effort, not a security boundary.
- A listener without a native marker and without project/external relevance is hidden; `external` detection is heuristic and can produce false positives.
- Windows has no process/listener adapter.
- Native marker attribution requires Pi's built-in agent bash/powershell to inject `PI_SESSION_ID`; if another extension replaces `bash` and drops the environment injection, attribution fails closed (no `agent` tier), never guessing.
- `PI_SESSION_ID` env is process-scoped: a listener double-forked after reparenting may still carry the env, but a host process cannot be proven to keep the same session id without the env.

## Execution order

### 0. Repository and documentation hygiene

- [x] Remove `.pi/construct.json` from Git and add the appropriate ignore rule.
- [x] Reconcile README, AGENTS.md, and MAP.md around the current three-origin behavior.
- [x] Remove stale roadmap and audit documents.
- [x] Run `npm run check` and `npm pack --dry-run` after the cleanup.

### 1. macOS attribution stability

- [x] Replace bash-tool replacement + scoped ancestry with native `PI_SESSION_ID` attribution (no wrapper, no ancestry).
- [x] Keep legacy env- or session-file-derived compatibility only while the native marker is absent; native foreign/empty markers stay authoritative.
- [x] Fail closed (no `agent` tier) when marker and metadata are both unavailable.
- [ ] Expand macOS real cases: Python, Hugo, wrappers (`npm`/`npx`), tmux, daemonization, `/reload`, process exit, permissions, and missing tools; the owned-listener real-host smoke is covered by `npm run integration`.

**Exit criteria:** ordinary macOS agent-started servers remain visible across refresh and `/reload`; attribution failures do not hang or leak resources; no unrelated listener is promoted to `agent`.

### 2. Runtime hardening and integration coverage

- [x] Real Pi extension-host integration through `createAgentSessionRuntime`/`createAgentSessionServices`, default resource loader, and the real `index.ts` (`npm run integration`).
- [x] Serialize refreshes, coalesce queued work, abort session lookups on shutdown/reload, bound adapter subprocesses, and ignore stale results.
- [x] Race every awaited adapter/metadata call against the session deadline so never-settling operations cannot wedge the refresh loop.
- [x] Preserve the last successful footer after a failed scan, clear it after a successful empty scan, and age recent partial/failed observations with a 30s TTL.
- [x] Expand scanner health so partial/malformed adapter results are never confused with a complete inventory; basic success/failure/partial/unavailable states exist.

**Exit criteria:** lifecycle tests cover reload/shutdown races and the real Pi integration has one repeatable smoke test that verifies builtin preservation and session-marker attribution.

### 3. Broader platform adapters

- [ ] Establish the support matrix for currently targeted macOS and Linux plus required permissions/tools.
- [ ] Harden IPv4, IPv6, wildcard, loopback, IPv4-mapped IPv6, and platform-specific address parsing (partial coverage already in `address.test.ts`).
- [ ] Normalize cwd paths across macOS aliases, symlinks, case-insensitive filesystems, containers, and exited processes (realpath canonicalization + disappearing-path tests done).
- [ ] Reduce duplicate macOS subprocess work where listener and cwd queries can be combined.
- [ ] Run the real integration smoke on a local Linux host too, now that the real adapters (`ss`, `/proc`) are exercised by unit tests.

**Exit criteria:** each supported OS has a tested adapter, graceful capability degradation, and no POSIX assumptions in shared classification/runtime code.

### 4. Product semantics and diagnostics

- [ ] Add configurable ignore ports/processes and independent controls for project/external tiers.
- [ ] Add a `/tripwire` diagnostic view only if normal footer behavior remains difficult to explain.
- [ ] Decide how users can distinguish an empty inventory from scanner or attribution unavailability.

**Exit criteria:** false positives are controllable, terminal behavior is safe, and diagnostics do not expose sensitive process environments or full commands to LLM context.

### 5. Local validation, release, and compatibility

- [x] Remove hosted GitHub CI and disable GitHub Actions; retain tests and integration coverage for local use.
- [ ] Check in real output fixtures for listener, cwd, process-tree, permission, and disappearing-process cases.
- [x] Keep Pi core peer/dev dependency ranges at `"*"` and lock the development install to the current API.
- [x] Make `npm run verify` the local release gate, including checks, real-host integration, package dry-run, and whitespace validation.

**Exit criteria:** releases are reproducible, package contents are intentional, and supported Pi/API versions are documented.

### 6. Advanced attribution — someday/maybe

- [ ] Add a Windows listener/process/cwd adapter if there is user demand and a maintainable native strategy.
- [ ] Handle tmux and daemonized/double-forked processes only where attribution can be proven.
- [ ] Improve wrapper labels (`npm`, `npx`, `node`) without exposing full commands.

**Exit criteria:** advanced cases have explicit confidence boundaries and never require Tripwire to manage unrelated processes.

## Code review backlog (checkout `196c39d`) — disposition

The review's findings were addressed in this working session. Each item is **Resolved** or explicitly **Deferred** below.

### Resolved — bash replacement changed more than attribution

Removed `installBashAttribution()` and bash-tool wrapping entirely. `index.ts` wires only `session_start`/`tool_call`/`tool_result`/`session_shutdown`; it never registers or wraps tools. Attribution relies on the native `PI_SESSION_ID` that Pi's real builtin bash/powershell injects for agent-spawned commands (user `!`/`!!` commands are not tagged by Pi, though their children may inherit the parent Pi process's environment). Configured `commandPrefix`, `shellPath`, and standard `PI_SESSION_ID`/`PI_SESSION_FILE`/`PI_PROVIDER`/`PI_MODEL`/`PI_REASONING_LEVEL` are preserved because nothing is wrapped. The real SDK integration test asserts `bash.source === "builtin"`, the custom shell and prefix are honored, and all five Pi env vars reach a spawned child.

### Resolved — Pi-wide ancestry was not current-session agent proof

Deleted `ancestry.ts` and its tests. There is no root-PID scan and no ancestry tier. The only `agent` proof is a native session marker matching the current session id (or, when the native marker is absent, the legacy file-derived hash). A foreign/empty native marker always vetoes legacy attribution. Added classification tests for foreign + empty native markers vetoing legacy attribution.

### Resolved — scanner health conflated partial and complete inventories

`scan()` now returns one of `complete | partial | failed | unavailable`, merged across adapters. A `partial`/`failed` adapter prevents claiming `complete`. `lsofResult()` with nonempty unrecognized or address-less stdout returns `partial`, never `complete`; missing tools are `unavailable`; nonzero exits with usable stdout keep their listeners as `partial`. `ssResult()` with missing ownership is `partial`, and it parses every owner tuple of a shared socket.

### Resolved — shared Linux sockets lost all but the first process owner

`ss.ts` now collects every `(process,pid,fd)` tuple from the `users:` field via a global `matchAll`; a multi-owner fixture asserts all owners survive so the attributable one can win classification.

### Resolved — metadata work was unbounded / silently capped

Marker and cwd reads are batched in groups of 32 with no first-64 truncation (`readPidBatches`); each batch is bounded (subprocess timeouts) and the whole metadata pass shares one deadline. A large-inventory test asserts candidates beyond 64 are still read, and shutdown mid-batch cancels further batches.

### Resolved — footer truncation counted UTF-16 units

`format.ts` uses Pi TUI `truncateToWidth` for display-width-safe labels, strips C0/C1, bidi controls, and line/paragraph separators, and no longer emits speculative HTTP/OSC8 links (a TCP listener is not proof of HTTP). CJK/emoji/combining/control and narrow-terminal fixtures cover width, surrogate, and grapheme safety, preserving the default footer.

### Resolved — session/lifecycle tests did not establish the guarantees

Added a real Pi extension-host integration test through `createAgentSessionRuntime`/`createAgentSessionServices` with an isolated temp cwd/agentDir, in-memory settings (`shellPath`, `commandPrefix`), the real default resource loader + `index.ts`, a UI spy, the active registered builtin bash from `session.agent.state.tools` executed with Pi-supplied context (no fabricated context), `session.reload()`, and `runtime.newSession()`. It verifies bash stays builtin, configured shell/prefix and `PI_SESSION_ID`/`PI_SESSION_FILE`/`PI_PROVIDER`/`PI_MODEL`/`PI_REASONING_LEVEL` reach a spawned child, owned listeners render `accent` while an untagged listener renders `dim`, the native marker survives reload, and a new session does not leak accent. No model calls, no outbound network, and no user `~/.pi` data are touched. The integration suite also checks shutdown clearing, early listener exit, one-shot cleanup, PID recovery and temp removal after disposal failure, and bounded termination of an owned test child that ignores SIGTERM. `/resume` and `/fork` are not covered by the integration test. Unit tests additionally assert stale work starts no new metadata subprocesses, shutdown during marker/cwd lookup cancels it, and a never-settling scanner cannot wedge the refresh loop.

### Deferred — Windows adapter and tmux/daemonized attribution

No Windows process/listener adapter exists and no user demand justifies one. tmux/daemonized attribution is only pursued where it can be proven; the current model requires the native session marker in the process environment, so a listener that loses it is not promoted to `agent`. These remain "someday/maybe" items below.

### Deferred — wrapper label resolution and per-tier controls

Improving `npm`/`npx`/`node` wrapper labels and adding configurable ignore/tier controls are product scope beyond the footer line and remain in milestones 3/4/6.

## Working method

For each milestone:

1. Review the relevant code and tests before editing.
2. Implement one narrowly scoped item.
3. Add or update focused tests.
4. Run `npm run verify` and any additional platform-specific smoke test.
5. Update MAP.md status.
6. Make one focused commit.

Do not start the next item until the current item's exit criteria are met or the blocker is documented here.

## Non-goals

- Tripwire never kills, restarts, opens, or manages processes.
- Tripwire does not inject full command lines, environments, or process inventories into LLM context.
- Tripwire does not replace or wrap Pi's built-in `bash`/`powershell` tools, and does not scan process ancestry.
- The footer does not become a replacement for Pi's whole footer.
- Global PID snapshots are intentionally not used; they cannot prove that a listener belongs to this Pi session.
