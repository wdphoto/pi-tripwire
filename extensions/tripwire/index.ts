import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { TripwireRuntime } from "./runtime.ts";

export default function tripwire(pi: ExtensionAPI) {
  const runtime = new TripwireRuntime();

  pi.on("session_start", (_event, ctx) => runtime.start(ctx));
  pi.on("tool_call", (event) => runtime.onToolCall(event));
  pi.on("tool_result", (event) => runtime.onToolResult(event));
  pi.on("session_shutdown", () => runtime.stop());
}
