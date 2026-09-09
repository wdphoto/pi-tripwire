import { realpathSync } from "node:fs";
import type { ExtensionContext, ToolCallEvent, ToolResultEvent } from "@earendil-works/pi-coding-agent";
import { isLocalHost } from "./address.ts";
import { classifyListeners, compareListeners } from "./classify.ts";
import { DEFAULT_CONFIG } from "./config.ts";
import { readProcessCwds } from "./cwd.ts";
import { readTripwireMarkers } from "./env.ts";
import { formatFooterStatus } from "./format.ts";
import { DefaultListenerScanner, type ListenerScanner } from "./scanner.ts";
import { isCurrentSession, legacySessionId } from "./session.ts";
import type { TrackedListener, TripwireConfig } from "./types.ts";

/**
 * Bound an awaited operation to the deadline signal even if the underlying
 * promise never settles (a scanner or fs/metadata call that ignores aborts).
 * The signal listener is removed on either side, and late results are discarded,
 * so this never wedges `refreshing` or leaves the caller awaiting forever.
 */
function raceDeadline<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const finish = (settle: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      settle();
    };
    const abortReason = () => (signal.reason instanceof Error ? signal.reason : new DOMException("aborted", "AbortError"));
    const onAbort = () => finish(() => reject(abortReason()));
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    // Always attach handlers so a later rejection is consumed even when the
    // signal was already aborted; otherwise it surfaces as an unhandledRejection.
    promise.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    );
  });
}

type SessionState = {
  ctx: ExtensionContext;
  controller: AbortController;
  timer?: ReturnType<typeof setTimeout>;
  refreshing: boolean;
  queued: boolean;
  sessionId: string;
  legacyId?: string;
  projectRoot: string;
  inventory: Map<string, { entry: TrackedListener; seenAt: number }>;
};

export class TripwireRuntime {
  private state: SessionState | undefined;
  private readonly scanner: ListenerScanner;
  private readonly config: TripwireConfig;

  constructor(private readonly options: {
    config?: TripwireConfig;
    scanner?: ListenerScanner;
    readMarkers?: typeof readTripwireMarkers;
    readCwds?: typeof readProcessCwds;
    now?: () => number;
  } = {}) {
    this.config = options.config ?? DEFAULT_CONFIG;
    this.scanner = options.scanner ?? new DefaultListenerScanner(this.config);
  }

  start(ctx: ExtensionContext): void {
    this.stop();
    if (!ctx.hasUI) return;
    let projectRoot = ctx.cwd;
    try { projectRoot = realpathSync(ctx.cwd); } catch { /* Best-effort root resolution. */ }
    const legacyId = legacySessionId(ctx.sessionManager.getSessionFile());
    const state: SessionState = {
      ctx, projectRoot, controller: new AbortController(), refreshing: false, queued: false,
      sessionId: ctx.sessionManager.getSessionId(),
      ...(legacyId ? { legacyId } : {}),
      inventory: new Map(),
    };
    this.state = state;
    void this.refresh(state);
  }

  stop(): void {
    const state = this.state;
    this.state = undefined;
    if (!state) return;
    state.controller.abort();
    clearTimeout(state.timer);
    try {
      state.ctx.ui.setStatus(this.config.statusKey, undefined);
    } catch {
      // The observer must not let an already-tearing-down UI reject shutdown.
    }
  }

  onToolCall(event: ToolCallEvent): void {
    if (event.toolName === "bash" || event.toolName === "powershell") this.schedule(this.config.refreshDebounceMs);
  }

  onToolResult(event: ToolResultEvent): void {
    if (event.toolName === "bash" || event.toolName === "powershell") this.schedule(100);
  }

  private schedule(delay: number): void {
    const state = this.state;
    if (!state) return;
    if (state.refreshing) {
      state.queued = true;
      return;
    }
    clearTimeout(state.timer);
    state.timer = setTimeout(() => void this.refresh(state), delay);
    state.timer.unref?.();
  }

  private async refresh(state: SessionState): Promise<void> {
    if (this.state !== state) return;
    state.refreshing = true;
    state.queued = false;
    // One deadline covers the entire inventory/metadata pass, not each PID in turn.
    const signal = AbortSignal.any([state.controller.signal, AbortSignal.timeout(this.config.scanTimeoutMs)]);
    try {
      const scan = await raceDeadline(this.scanner.scan(signal), signal);
      signal.throwIfAborted();
      if (scan.status === "complete" || scan.status === "partial") {
        const listeners = scan.listeners.filter((listener) => isLocalHost(listener.host));
        const pids = [...new Set(listeners.map((listener) => listener.pid))];
        const markers = await raceDeadline((this.options.readMarkers ?? readTripwireMarkers)(pids, signal), signal)
          .catch(() => new Map());
        signal.throwIfAborted();
        const unattributed = pids.filter((pid) => !isCurrentSession(markers.get(pid), state.sessionId, state.legacyId));
        const cwds = this.config.includeProjectListeners && unattributed.length
          ? await raceDeadline((this.options.readCwds ?? readProcessCwds)(unattributed, signal), signal)
            .catch(() => new Map())
          : new Map<number, string>();
        signal.throwIfAborted();
        const tracked = classifyListeners({
          ...this.config, ...state, listeners, markers, cwds,
        });
        if (scan.status === "complete") state.inventory.clear();
        const now = (this.options.now ?? Date.now)();
        for (const entry of tracked) state.inventory.set(`${entry.label}:${entry.port}`, { entry, seenAt: now });
      }
    } catch {
      // Failed/expired reads preserve recent observations, never stale session work.
    } finally {
      state.refreshing = false;
      if (this.state === state) {
        const now = (this.options.now ?? Date.now)();
        for (const [key, item] of state.inventory) {
          if (now - item.seenAt >= this.config.staleAfterMs) state.inventory.delete(key);
        }
        const entries = [...state.inventory.values()].map((item) => item.entry).sort(compareListeners);
        try {
          state.ctx.ui.setStatus(this.config.statusKey, formatFooterStatus(entries, state.ctx.ui.theme, this.config));
        } catch {
          // The observer must not reject a background task if the UI is tearing down.
        } finally {
          this.schedule(state.queued ? 0 : this.config.refreshMs);
        }
      }
    }
  }
}
