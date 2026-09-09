import { relative, isAbsolute, sep } from "node:path";
import { isLocalHost } from "./address.ts";
import { DEV_COMMANDS } from "./config.ts";
import { isCurrentSession } from "./session.ts";
import type { ListenerOrigin, RawListener, TrackedListener, TripwireMarker } from "./types.ts";

export function labelForCommand(command: string): string {
  const lower = (command.split(/[\\/]/).pop() ?? command).toLowerCase();
  return /^python(?:\d+(?:\.\d+)*)?$/.test(lower) ? "python" : lower;
}

export function isUnderPath(path: string, root: string): boolean {
  if (!isAbsolute(path) || !isAbsolute(root)) return false;
  const child = relative(root, path);
  return child === "" || (child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child));
}

const ORIGIN_PRIORITY: Record<ListenerOrigin, number> = { agent: 0, project: 1, external: 2 };

export function compareListeners(a: TrackedListener, b: TrackedListener): number {
  return ORIGIN_PRIORITY[a.origin] - ORIGIN_PRIORITY[b.origin] || a.port - b.port || a.label.localeCompare(b.label);
}

export function classifyListeners(options: {
  listeners: RawListener[];
  markers: Map<number, TripwireMarker>;
  sessionId: string;
  legacyId?: string;
  projectRoot: string;
  cwds: Map<number, string>;
  includeProjectListeners: boolean;
  includeExternalListeners: boolean;
}): TrackedListener[] {
  const byKey = new Map<string, TrackedListener>();
  for (const listener of options.listeners) {
    if (!isLocalHost(listener.host)) continue;
    const label = labelForCommand(listener.command);
    const cwd = options.cwds.get(listener.pid);
    const origin = isCurrentSession(options.markers.get(listener.pid), options.sessionId, options.legacyId) ? "agent" :
      options.includeProjectListeners && cwd && isUnderPath(cwd, options.projectRoot) ? "project" :
      options.includeExternalListeners && DEV_COMMANDS.has(label) ? "external" : undefined;
    if (!origin) continue;
    const candidate: TrackedListener = { ...listener, label, origin };
    const key = `${label}:${listener.port}`;
    const existing = byKey.get(key);
    if (!existing || compareListeners(candidate, existing) < 0) byKey.set(key, candidate);
  }
  return [...byKey.values()].sort(compareListeners);
}
