/** Loopback hosts: the only hosts that may be reached over plain http (same set the core accepts). */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

/** True when hostname is a loopback host; accepts IPv6 with or without the URL brackets. */
export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.replace(/^\[|\]$/g, ""));
}
