/**
 * Optional host permission for the loopback local model server. The manifest lists the three
 * loopback origin patterns; this module asks the browser for one of them.
 */

import { isLoopbackHost } from "./loopbackHost";

/** Origin patterns the manifest lists as optional host permissions, one per loopback host form. */
export const LOOPBACK_ORIGIN_PATTERNS = [
  "http://127.0.0.1/*",
  "http://localhost/*",
  "http://[::1]/*",
] as const;

/** The one part of the permissions API this module calls. */
export interface LoopbackPermissionsApi {
  request(request: { origins: string[] }): Promise<boolean>;
}

/** Origin pattern for a loopback host, or null when the host is not loopback or not listed in the manifest. */
export function loopbackOriginPattern(host: string): string | null {
  const bare = host.replace(/^\[|\]$/g, "");
  const authority = bare.includes(":") ? `[${bare}]` : bare;
  const pattern = `http://${authority}/*`;
  if (!isLoopbackHost(host)) return null;
  return (LOOPBACK_ORIGIN_PATTERNS as readonly string[]).includes(pattern) ? pattern : null;
}

/**
 * Asks the browser for the loopback origin of host. Resolves to whether it was granted.
 * Call only from a user gesture handler (a click): the browser refuses the request otherwise.
 * A non-loopback host, or one with no listed pattern, returns false without any request.
 */
export function requestLoopbackPermission(
  api: LoopbackPermissionsApi,
  host: string,
): Promise<boolean> {
  const pattern = loopbackOriginPattern(host);
  if (pattern === null) return Promise.resolve(false);
  // No await before the request: the browser needs it inside the gesture's call stack.
  return api.request({ origins: [pattern] });
}

/** A click listener that requests the loopback permission for host and reports whether it was granted. */
export function onLoopbackPermissionClick(
  api: LoopbackPermissionsApi,
  host: string,
  onResult: (granted: boolean) => void,
): () => void {
  return () => {
    // A rejected request (e.g. no user gesture) counts as not granted, so the UI never stays idle.
    void requestLoopbackPermission(api, host).then(onResult, () => onResult(false));
  };
}
