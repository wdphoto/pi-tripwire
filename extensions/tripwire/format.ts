import { truncateToWidth } from "@earendil-works/pi-tui";
import type { TrackedListener, TripwireConfig } from "./types.ts";

type MinimalTheme = { fg(color: string, text: string): string };

export function sanitizeFooterLabel(label: string): string {
  return label.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, "").trim() || "process";
}

export function formatFooterStatus(
  entries: TrackedListener[],
  theme: MinimalTheme,
  config: Pick<TripwireConfig, "maxFooterItems" | "maxLabelWidth">,
): string | undefined {
  if (entries.length === 0) return undefined;
  const visible = entries.slice(0, config.maxFooterItems);
  const parts = visible.map((entry) => {
    const label = truncateToWidth(sanitizeFooterLabel(entry.label), config.maxLabelWidth);
    return theme.fg(entry.origin === "agent" ? "accent" : "dim", `${label}:${entry.port}`);
  });
  const overflow = entries.length - visible.length;
  if (overflow > 0) parts.push(theme.fg("muted", `+${overflow}`));
  return parts.join(" ");
}
