/** Settings of the extension. The only place these literals live. */

/** Longest a single core request may take, in milliseconds. */
export const REQUEST_TIMEOUT_MS = 5000;

/** Delay between two job status polls, in milliseconds. */
export const POLL_MS = 500;

/** Time after which an unfinished tagging job counts as timed out, in milliseconds. */
export const MAX_WAIT_MS = 30000;

/** Set by the build (esbuild `define`) from `KATA_EXTENSION_OIDC_AUTHORITY`; undeclared in tests. */
declare const __KATA_OIDC_AUTHORITY__: string | undefined;
/** Set by the build (esbuild `define`) from `KATA_EXTENSION_OIDC_CLIENT_ID`; undeclared in tests. */
declare const __KATA_OIDC_CLIENT_ID__: string | undefined;

/** Pocket ID issuer URL (no trailing slash). The build sets the real host; the placeholder stays without it. */
export const OIDC_AUTHORITY =
  typeof __KATA_OIDC_AUTHORITY__ === "string" ? __KATA_OIDC_AUTHORITY__ : "https://pocket-id.invalid";

/** OAuth client id registered for the extension in Pocket ID. The build can replace the placeholder. */
export const OIDC_CLIENT_ID = typeof __KATA_OIDC_CLIENT_ID__ === "string" ? __KATA_OIDC_CLIENT_ID__ : "kata-extension";

/** Scopes requested at sign-in; offline_access asks for a refresh token. */
export const OIDC_SCOPE = "openid profile offline_access";

/** Authorization endpoint path, relative to OIDC_AUTHORITY. */
export const OIDC_AUTHORIZE_PATH = "/authorize";

/** Token endpoint path, relative to OIDC_AUTHORITY. */
export const OIDC_TOKEN_PATH = "/api/oidc/token";

/** A background refresh starts this long before the access token expires, in milliseconds. */
export const OIDC_REFRESH_LEEWAY_MS = 60000;
