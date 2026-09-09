import { createHash } from "node:crypto";
import type { TripwireMarker } from "./types.ts";

/** Read-only compatibility with servers tagged by Tripwire <= 0.0.7. */
export function legacySessionId(sessionFile: string | undefined): string | undefined {
  return sessionFile ? createHash("sha256").update(`session:${sessionFile}`).digest("hex").slice(0, 24) : undefined;
}

export function isCurrentSession(marker: TripwireMarker | undefined, sessionId: string, legacyId?: string): boolean {
  // An explicit native marker always wins, including a foreign or empty one.
  if (marker?.session !== undefined) return Boolean(sessionId) && marker.session === sessionId;
  return Boolean(legacyId) && marker?.legacySession === legacyId;
}
