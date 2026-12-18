/**
 * Fetches the OIDC settings the core serves for the extension (issuer and client id), so the
 * extension does not hard-code them. The issuer is checked like the core checks its own token
 * and discovery endpoints: https only, http only for a loopback host, no user info, a host
 * required. Anything unsafe or malformed is refused with an OidcSettingsError.
 */

import { REQUEST_TIMEOUT_MS } from "./config";
import { CoreOfflineError, CoreTimeoutError } from "./coreClientErrors";
import { isLoopbackHost } from "./loopbackHost";
import type { Routes } from "./generated/coreApi";

/** The core reply for the settings route, from the generated contract. */
type SettingsBody = Routes["GET /v1/oidc/extension-settings"]["response"];

/** Path on the core that serves the extension's OIDC settings. */
export const OIDC_SETTINGS_PATH = "/v1/oidc/extension-settings";

/** Settings the core hands the extension: the issuer without a trailing slash, and the client id. */
export interface OidcSettings {
  issuer: string;
  clientId: string;
}

/** Fetching or checking the OIDC settings failed; the message names the cause, never a secret. */
export class OidcSettingsError extends Error {}

/** Subset of the fetch API used here; injected so tests can fake it. */
export type SettingsFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Returns the issuer without trailing slashes when it is a safe issuer URL, else throws. */
function checkedIssuer(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new OidcSettingsError("OIDC issuer is not a valid URL");
  }
  if (url.hostname === "" || url.username !== "" || url.password !== "") {
    throw new OidcSettingsError("OIDC issuer must be an absolute URL with a host and no user info");
  }
  const secure = url.protocol === "https:";
  const loopbackHttp = url.protocol === "http:" && isLoopbackHost(url.hostname);
  if (!secure && !loopbackHttp) {
    throw new OidcSettingsError("OIDC issuer must use https (http only for a loopback host)");
  }
  if (url.search !== "" || url.hash !== "") {
    throw new OidcSettingsError("OIDC issuer must not contain a query or fragment");
  }
  return raw.replace(/\/+$/, "");
}

/** Reads the settings body; throws OidcSettingsError when a field is missing or not a string. */
function parseSettings(body: unknown): OidcSettings {
  const fields: Partial<SettingsBody> = typeof body === "object" && body !== null ? body : {};
  if (typeof fields.issuer !== "string" || fields.issuer === "") {
    throw new OidcSettingsError("core OIDC settings lack issuer");
  }
  if (typeof fields.client_id !== "string" || fields.client_id === "") {
    throw new OidcSettingsError("core OIDC settings lack client_id");
  }
  return { issuer: checkedIssuer(fields.issuer), clientId: fields.client_id };
}

/**
 * Fetches `{baseUrl}/v1/oidc/extension-settings` with a REQUEST_TIMEOUT_MS abort and returns
 * the checked settings. A timeout throws CoreTimeoutError and a network failure throws
 * CoreOfflineError, as CoreClient does, so the panel shows the unreachable text. Throws
 * OidcSettingsError on a 404 (core does not serve the settings), any other non-2xx status, a
 * non-JSON body, missing fields or an unsafe issuer.
 */
export async function fetchOidcSettings(
  baseUrl: string,
  fetchImpl: SettingsFetch = (url, init) => fetch(url, init),
): Promise<OidcSettings> {
  const url = `${baseUrl.replace(/\/+$/, "")}${OIDC_SETTINGS_PATH}`;
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetchImpl(url, { method: "GET", headers: { Accept: "application/json" }, signal });
  } catch {
    throw signal.aborted ? new CoreTimeoutError() : new CoreOfflineError();
  }
  if (response.status === 404) {
    throw new OidcSettingsError("core does not serve OIDC settings (404): check the core version");
  }
  if (!response.ok) {
    throw new OidcSettingsError(`core OIDC settings answered ${response.status}`);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new OidcSettingsError("core OIDC settings answer is not JSON");
  }
  return parseSettings(body);
}
