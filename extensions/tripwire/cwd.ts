import { readlink, realpath } from "node:fs/promises";
import { readPidBatches, runProcess } from "./process.ts";

/** Parse `lsof -a -p <pids> -d cwd -Fn` into pid -> cwd. */
export function parseLsofCwdOutput(output: string): Map<number, string> {
  const cwds = new Map<number, string>();
  let pid = 0;
  let inCwdRecord = false;
  for (const line of output.split("\n")) {
    if (line.startsWith("p")) {
      pid = Number(line.slice(1));
      inCwdRecord = false;
    } else if (line.startsWith("f")) {
      inCwdRecord = line === "fcwd";
    } else if (inCwdRecord && line.startsWith("n") && Number.isInteger(pid) && pid > 0 && line.length > 1) {
      cwds.set(pid, line.slice(1));
    }
  }
  return cwds;
}

export async function canonicalizeCwds(cwds: Map<number, string>, signal?: AbortSignal): Promise<Map<number, string>> {
  const result = new Map<number, string>();
  await Promise.all([...cwds].map(async ([pid, cwd]) => {
    if (signal?.aborted) return;
    try {
      const path = await realpath(cwd);
      if (!signal?.aborted) result.set(pid, path);
    } catch {
      // Exited/deleted/inaccessible cwd: do not guess project membership.
    }
  }));
  return result;
}

/** Bound lookup concurrency without dropping processes after the first batch. */
export async function readProcessCwds(pids: number[], signal?: AbortSignal): Promise<Map<number, string>> {
  if (process.platform !== "linux" && process.platform !== "darwin") return new Map();
  return readPidBatches(pids, async (batch) => {
    let cwds: Map<number, string>;
    if (process.platform === "linux") {
      cwds = new Map(await Promise.all(batch.map(async (pid): Promise<[number, string]> => {
        try {
          return [pid, await readlink(`/proc/${pid}/cwd`)];
        } catch {
          return [pid, ""];
        }
      })));
      for (const [pid, cwd] of cwds) if (!cwd) cwds.delete(pid);
    } else {
      const output = await runProcess("lsof", ["-a", "-p", batch.join(","), "-d", "cwd", "-Fn"], signal);
      // A disappearing PID may cause a nonzero exit with useful partial stdout.
      cwds = parseLsofCwdOutput(output.stdout);
    }
    return canonicalizeCwds(cwds, signal);
  }, signal);
}
