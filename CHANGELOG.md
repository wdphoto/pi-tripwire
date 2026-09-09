# Changelog

## 0.0.8

Cleanup and correctness release. Checked against Pi 0.84.1; Node.js 22.19 or newer is required.

- Attribute agent-started servers using Pi's native `PI_SESSION_ID`, without replacing shell tools or scanning process ancestry. Preserve configured shells, prefixes, and execution context. Retain legacy marker compatibility when the native marker is absent.
- Distinguish complete, partial, failed, and unavailable listener inventories. Preserve valid records from malformed output and parse every owner of shared Linux sockets.
- Batch process metadata reads without a fixed PID cap, canonicalize project paths, and bound refreshes across cancellation and shutdown. Expire stale observations after failed scans.
- Make footer labels Unicode-width safe and strip unsafe controls. Remove guessed HTTP links: a TCP listener does not establish HTTP support.
- Add real Pi SDK integration coverage for tool preservation, attribution, reload, new sessions, shutdown, and test-resource cleanup.

Dimmed listeners indicate relevance, not proof of human ownership. macOS environment reads remain best-effort; Windows discovery is unsupported. Real-host `/resume` and `/fork` coverage remains pending.
