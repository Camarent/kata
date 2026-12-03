/** Loopback hosts: the only hosts that may be reached over plain http (same set the core accepts). */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

/** Removes one pair of URL brackets around an IPv6 host; an unbalanced bracket stays, so "[::1" is not loopback. */
function unbracket(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}

/** True when hostname is a loopback host; accepts IPv6 with or without the URL brackets. */
export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(unbracket(hostname));
}

/** True when traffic to hostname would travel unencrypted off this machine: plain http to a non-loopback host. */
export function needsUnencryptedWarning(scheme: string, hostname: string): boolean {
  return scheme === "http" && !isLoopbackHost(hostname);
}
