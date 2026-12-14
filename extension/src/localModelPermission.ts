/**
 * Host permission for the local model server. The manifest lists the three loopback origin patterns
 * as required; any other host is an optional permission that this module asks the browser for.
 */

import type { LocalModelSettings } from "./localModel";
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

/** The permissions API calls: request origins, and check whether they are already granted. */
export interface HostPermissionsApi extends LoopbackPermissionsApi {
  contains(request: { origins: string[] }): Promise<boolean>;
}

/** Host as a URL authority: IPv6 gets brackets, with or without them in the input. */
function authorityOf(host: string): string {
  const bare = host.replace(/^\[|\]$/g, "");
  return bare.includes(":") ? `[${bare}]` : bare;
}

/** Origin pattern for a loopback host, or null when the host is not loopback or not listed in the manifest. */
export function loopbackOriginPattern(host: string): string | null {
  const pattern = `http://${authorityOf(host)}/*`;
  if (!isLoopbackHost(host)) return null;
  return (LOOPBACK_ORIGIN_PATTERNS as readonly string[]).includes(pattern)
    ? pattern
    : null;
}

/** Origin pattern `scheme://host/*` for the settings' host, any host. Loopback http gives its manifest pattern. */
export function originPattern(settings: LocalModelSettings): string {
  return `${settings.scheme}://${authorityOf(settings.host)}/*`;
}

/**
 * Asks the browser for the origin of the settings' host. Resolves to whether it was granted.
 * Loopback http is a required permission (the manifest lists it), so it resolves true without a request.
 * Loopback over any other scheme is not listed, so it is requested like any other host.
 * Call only from a user gesture handler: the request must stay in the gesture's call stack.
 */
export function requestHostPermission(
  api: LoopbackPermissionsApi,
  settings: LocalModelSettings,
): Promise<boolean> {
  if (isRequiredLoopback(settings)) return Promise.resolve(true);
  // No await before the request: the browser needs it inside the gesture's call stack.
  return api.request({ origins: [originPattern(settings)] });
}

/** Loopback http is listed in the manifest, so it is always granted. */
function isRequiredLoopback(settings: LocalModelSettings): boolean {
  return settings.scheme === "http" && isLoopbackHost(settings.host);
}

/** True when the settings' host is usable without asking: loopback http always, any other origin once granted. */
export async function hasHostPermission(
  api: Pick<HostPermissionsApi, "contains">,
  settings: LocalModelSettings,
): Promise<boolean> {
  if (isRequiredLoopback(settings)) return true;
  return api.contains({ origins: [originPattern(settings)] });
}
