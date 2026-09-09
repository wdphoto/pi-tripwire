import type { TripwireConfig } from "./types.ts";

export const DEFAULT_CONFIG: TripwireConfig = {
  refreshMs: 10_000,
  refreshDebounceMs: 250,
  scanTimeoutMs: 3_000,
  staleAfterMs: 30_000,
  maxFooterItems: 5,
  maxLabelWidth: 24,
  statusKey: "tripwire",
  includeProjectListeners: true,
  includeExternalListeners: true,
};

export const DEV_COMMANDS = new Set([
  "astro",
  "bun",
  "caddy",
  "cargo",
  "deno",
  "go",
  "hugo",
  "java",
  "next",
  "ngrok",
  "node",
  "npm",
  "npx",
  "php",
  "pnpm",
  "python",
  "python3",
  "ruby",
  "serve",
  "vite",
  "yarn",
]);
