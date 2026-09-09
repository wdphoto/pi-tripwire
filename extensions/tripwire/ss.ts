import { parseAddressPort } from "./address.ts";
import { runProcess, type ProcessOutput } from "./process.ts";
import type { ScanResult } from "./scanner.ts";
import type { RawListener, TripwireConfig } from "./types.ts";

// ("name",pid=123,fd=7) owner tuples as emitted in the `users:` field.
const OWNER_TUPLE = /\("([^"\n]+)",pid=(\d+),fd=\d+\)/g;

export function ssResult(output: ProcessOutput): ScanResult {
  const listeners: RawListener[] = [];
  let partial = Boolean(output.stderr);
  for (const line of output.stdout.split("\n")) {
    if (!line.trim()) continue;
    const fields = line.trim().split(/\s+/);
    const address = fields[0] === "LISTEN" ? parseAddressPort(fields[3] ?? "") : undefined;
    const owners = [...line.matchAll(OWNER_TUPLE)];
    if (!address || owners.length === 0) {
      partial = true;
      continue;
    }
    // Replace every valid owner tuple with a fixed token, then the whole users:
    // field must collapse to exactly a well-formed, comma-separated sequence
    // inside a closed wrapper. Any residual text (malformed/truncated owner,
    // missing close or `users:` label, broken ordering) marks the row partial
    // while the valid owners are still kept.
    const usersAt = line.indexOf("users:(");
    if (usersAt === -1) {
      partial = true;
    } else {
      const tail = line.slice(usersAt).replace(OWNER_TUPLE, "@");
      if (!/^users:\(@(?:,@)*\)$/.test(tail.trim())) partial = true;
    }
    for (const owner of owners) {
      const pid = Number(owner[2]);
      if (Number.isInteger(pid) && pid > 0) {
        listeners.push({ pid, command: owner[1]!, ...address, protocol: "tcp" });
      } else {
        partial = true;
      }
    }
  }
  return {
    listeners,
    status: output.code === 0 ? (partial ? "partial" : "complete") : listeners.length ? "partial" :
      output.code === "ENOENT" ? "unavailable" : "failed",
  };
}

export class SsScanner {
  constructor(private readonly config: Pick<TripwireConfig, "scanTimeoutMs">) {}

  async scan(signal?: AbortSignal): Promise<ScanResult> {
    return ssResult(await runProcess("ss", ["-H", "-ltnp"], signal, this.config.scanTimeoutMs));
  }
}
