import { LsofScanner } from "./lsof.ts";
import { SsScanner } from "./ss.ts";
import type { RawListener, TripwireConfig } from "./types.ts";

export type ScanResult = {
  listeners: RawListener[];
  status: "complete" | "partial" | "failed" | "unavailable";
};

export interface ListenerScanner {
  scan(signal?: AbortSignal): Promise<ScanResult>;
}

export function mergeScans(results: ScanResult[]): ScanResult {
  const available = results.filter((result) => result.status !== "unavailable");
  const listeners = new Map<string, RawListener>();
  for (const result of available) {
    for (const listener of result.listeners) {
      const key = `${listener.pid}:${listener.host}:${listener.port}`;
      if (!listeners.has(key)) listeners.set(key, listener);
    }
  }
  return {
    listeners: [...listeners.values()],
    status: available.length === 0 ? "unavailable" :
      available.every((result) => result.status === "complete") ? "complete" :
      available.some((result) => result.status !== "failed") ? "partial" : "failed",
  };
}

export class DefaultListenerScanner implements ListenerScanner {
  private readonly adapters: ListenerScanner[];

  constructor(config: Pick<TripwireConfig, "scanTimeoutMs">, adapters?: ListenerScanner[]) {
    this.adapters = adapters ?? (process.platform === "linux"
      ? [new LsofScanner(config), new SsScanner(config)]
      : process.platform === "darwin" ? [new LsofScanner(config)] : []);
  }

  async scan(signal?: AbortSignal): Promise<ScanResult> {
    return mergeScans(await Promise.all(this.adapters.map(async (adapter): Promise<ScanResult> => {
      try {
        return await adapter.scan(signal);
      } catch {
        return { listeners: [], status: "failed" };
      }
    })));
  }
}
