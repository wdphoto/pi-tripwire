import { readFile } from "node:fs/promises";
import { readPidBatches, runProcess } from "./process.ts";
import type { TripwireMarker } from "./types.ts";

/** Parse environment only, never argv. ps whitespace output remains best-effort. */
export function parseTripwireEnvText(text: string, ps = false): TripwireMarker {
  const values = new Map<string, string>();
  for (const pair of text.split(ps ? /\s+/ : "\0")) {
    const index = pair.indexOf("=");
    if (index <= 0) continue;
    const key = pair.slice(0, index);
    // Ambiguous duplicates fail closed rather than choosing a convenient value.
    values.set(key, values.has(key) ? "" : pair.slice(index + 1));
  }
  if (values.has("PI_SESSION_ID")) return { session: values.get("PI_SESSION_ID")! };
  const legacySession = values.get("PI_TRIPWIRE_SESSION");
  return legacySession && values.get("PI_TRIPWIRE_ACTOR") === "agent" ? { legacySession } : {};
}

function psCommands(output: string): Map<number, string> {
  const commands = new Map<number, string>();
  for (const line of output.split("\n")) {
    const match = line.match(/^\s*(\d+)\s+(.*)$/);
    if (match) commands.set(Number(match[1]), match[2]!);
  }
  return commands;
}

/** Strip a separately observed argv prefix before looking for environment tokens. */
export function parsePsMarkers(withEnv: string, withoutEnv: string): Map<number, TripwireMarker> {
  const commands = psCommands(withoutEnv);
  const markers = new Map<number, TripwireMarker>();
  for (const [pid, text] of psCommands(withEnv)) {
    const command = commands.get(pid);
    if (command && text.startsWith(`${command} `)) {
      markers.set(pid, parseTripwireEnvText(text.slice(command.length + 1), true));
    }
  }
  return markers;
}

export async function readTripwireMarkers(
  pids: number[],
  signal?: AbortSignal,
): Promise<Map<number, TripwireMarker>> {
  if (process.platform !== "linux" && process.platform !== "darwin") return new Map();
  return readPidBatches(pids, async (batch) => {
    if (process.platform === "linux") {
      return new Map(await Promise.all(batch.map(async (pid): Promise<[number, TripwireMarker]> => {
        try {
          const text = await readFile(`/proc/${pid}/environ`, { encoding: "utf8", ...(signal ? { signal } : {}) });
          return [pid, parseTripwireEnvText(text)];
        } catch {
          return [pid, {}];
        }
      })));
    }
    const args = ["-p", batch.join(","), "-o", "pid=,command="];
    const [withEnv, withoutEnv] = await Promise.all([
      runProcess("ps", ["eww", ...args], signal),
      runProcess("ps", ["ww", ...args], signal),
    ]);
    return parsePsMarkers(withEnv.stdout, withoutEnv.stdout);
  }, signal);
}
