import { isIP } from "node:net";

export function normalizeHost(host: string): string {
  const plain = host.trim().toLowerCase().replace(/^\[(.*)\]$/, "$1").split("%", 1)[0]!;
  // URL canonicalizes expanded and IPv4-mapped IPv6 without resolving DNS.
  return isIP(plain) === 6 ? new URL(`http://[${plain}]`).hostname.slice(1, -1) : plain;
}

export function isLocalHost(host: string): boolean {
  const normalized = normalizeHost(host);
  if (["*", "localhost", "0.0.0.0", "::", "::1"].includes(normalized)) return true;
  if (isIP(normalized) === 4) return normalized.startsWith("127.");
  return /^::ffff:7f[0-9a-f]{2}:[0-9a-f]+$/.test(normalized);
}

export function parseAddressPort(value: string): { host: string; port: number } | undefined {
  const match = value.match(/^(.*):(\d+)$/);
  if (!match) return undefined;
  const host = normalizeHost(match[1]!);
  const port = Number(match[2]);
  if (!host || !Number.isInteger(port) || port <= 0 || port > 65_535) return undefined;
  if (!["*", "localhost"].includes(host) && !isIP(host)) return undefined;
  return { host, port };
}
