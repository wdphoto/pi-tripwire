import { parseAddressPort } from "./address.ts";
import { runProcess, type ProcessOutput } from "./process.ts";
import type { ScanResult } from "./scanner.ts";
import type { RawListener, TripwireConfig } from "./types.ts";

/**
 * One stateful pass over `lsof -Fpcfn` field output. Tracks pending process and
 * file records so a mixed good+incomplete inventory is reported as partial while
 * the valid listeners are still returned. `complete` is false when any record
 * has a malformed pid, a dangling file descriptor, a name-less owner, or output
 * that is not an expected field code.
 */
function parseLsofFieldOutput(output: string): { listeners: RawListener[]; complete: boolean } {
  const listeners: RawListener[] = [];
  let pid = 0;
  let command = "";
  let recordOpen = false;
  let expectAddress = false;
  let recordAddressSeen = false;
  let complete = true;

  const finalizeRecord = () => {
    if (recordOpen && (expectAddress || !recordAddressSeen)) complete = false;
    recordOpen = false;
    expectAddress = false;
    recordAddressSeen = false;
  };

  for (const rawLine of output.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const value = line.slice(1);
    if (line.startsWith("p")) {
      if (recordOpen) finalizeRecord();
      pid = Number(value);
      command = "";
      recordOpen = Number.isInteger(pid) && pid > 0;
      if (!recordOpen) complete = false;
    } else if (line.startsWith("c")) {
      if (expectAddress) {
        complete = false;
        expectAddress = false;
      }
      command = value;
    } else if (line.startsWith("f")) {
      if (expectAddress) complete = false; // two descriptors in a row -> dangling name
      expectAddress = true;
    } else if (line.startsWith("n")) {
      const address = recordOpen && Number.isInteger(pid) && pid > 0 && command
        ? parseAddressPort(value)
        : undefined;
      expectAddress = false;
      if (address) {
        recordAddressSeen = true;
        listeners.push({ pid, command, ...address, protocol: "tcp" });
      } else {
        complete = false; // malformed socket name
      }
    } else {
      complete = false;
    }
  }
  finalizeRecord();
  return { listeners, complete };
}

/** Field output avoids lsof's human-readable COMMAND truncation. */
export function parseLsofListeners(output: string): RawListener[] {
  return parseLsofFieldOutput(output).listeners;
}

export function lsofResult(output: ProcessOutput): ScanResult {
  const lines = output.stdout.split("\n").filter((line) => line.trim() !== "");
  // Exit 1 with no output means the selection matched no files.
  const empty = output.code === 1 && lines.length === 0 && !output.stderr;
  const { listeners, complete } = parseLsofFieldOutput(output.stdout);
  // A complete parse is empty output, or every non-empty line formed part of a
  // healthy record that produced a listener. Malformed or alien stdout is a
  // partial inventory, never a successful empty one.
  const wellFormed = complete && (lines.length === 0 || listeners.length > 0);
  const isComplete = empty || (output.code === 0 && !output.stderr && wellFormed);
  return {
    listeners,
    status: isComplete ? "complete" : listeners.length || output.code === 0 ? "partial" :
      output.code === "ENOENT" ? "unavailable" : "failed",
  };
}

export class LsofScanner {
  constructor(private readonly config: Pick<TripwireConfig, "scanTimeoutMs">) {}

  async scan(signal?: AbortSignal): Promise<ScanResult> {
    return lsofResult(await runProcess(
      "lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcfn"], signal, this.config.scanTimeoutMs,
    ));
  }
}
