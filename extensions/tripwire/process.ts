import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type ProcessOutput = { stdout: string; stderr: string; code: number | string };

/** Bounded, read-only subprocess execution. Never log process output. */
export async function runProcess(
  command: string,
  args: string[],
  signal?: AbortSignal,
  timeoutMs = 3_000,
): Promise<ProcessOutput> {
  if (signal?.aborted) return { stdout: "", stderr: "", code: "ABORT_ERR" };
  try {
    const output = await execFileAsync(command, args, {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
      ...(signal ? { signal } : {}),
    });
    return { ...output, code: 0 };
  } catch (error) {
    const result = error as { stdout?: string; stderr?: string; code?: number | string };
    return { stdout: result.stdout ?? "", stderr: result.stderr ?? "", code: result.code ?? "FAILED" };
  }
}

/** Bound concurrency/argv size without silently dropping the tail of the inventory. */
export async function readPidBatches<T>(
  pids: number[],
  readBatch: (pids: number[]) => Promise<Map<number, T>>,
  signal?: AbortSignal,
): Promise<Map<number, T>> {
  const unique = [...new Set(pids)].filter((pid) => Number.isInteger(pid) && pid > 0);
  const result = new Map<number, T>();
  for (let offset = 0; offset < unique.length && !signal?.aborted; offset += 32) {
    const batch = await readBatch(unique.slice(offset, offset + 32));
    if (signal?.aborted) break;
    for (const [pid, value] of batch) result.set(pid, value);
  }
  return result;
}
