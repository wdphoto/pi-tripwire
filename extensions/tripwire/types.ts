export type RawListener = {
  pid: number;
  command: string;
  port: number;
  host: string;
  protocol: "tcp";
};

export type TripwireMarker = {
  session?: string;
  legacySession?: string;
};

export type ListenerOrigin = "agent" | "project" | "external";

export type TrackedListener = RawListener & {
  label: string;
  origin: ListenerOrigin;
};

export type TripwireConfig = {
  refreshMs: number;
  refreshDebounceMs: number;
  scanTimeoutMs: number;
  staleAfterMs: number;
  maxFooterItems: number;
  maxLabelWidth: number;
  statusKey: string;
  includeProjectListeners: boolean;
  includeExternalListeners: boolean;
};
