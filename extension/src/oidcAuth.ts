/**
 * Pocket ID sign-in for the extension: authorization code flow with PKCE (S256) through
 * chrome.identity.launchWebAuthFlow, then background refresh of the access token. The issuer and
 * client id come from the core's settings (oidcSettings); the scope and paths come from config.ts.
 * Tokens go to the TokenStore with the settings they were issued under; they are never logged.
 */

import {
  OIDC_AUTHORIZE_PATH,
  OIDC_REFRESH_LEEWAY_MS,
  OIDC_SCOPE,
  OIDC_TOKEN_PATH,
  REQUEST_TIMEOUT_MS,
} from "./config";
import type { OidcSettings } from "./oidcSettings";
import type { OidcTokens, TokenStore } from "./tokenStore";

/** Subset of chrome.identity used here; injected so tests can fake it. */
export interface IdentityArea {
  getRedirectURL(): string;
  launchWebAuthFlow(details: { url: string; interactive: boolean }): Promise<string | undefined>;
}

/** Subset of the crypto API used here (random bytes and SHA-256). */
export interface CryptoArea {
  getRandomValues<T extends ArrayBufferView<ArrayBuffer>>(array: T): T;
  subtle: { digest(algorithm: AlgorithmIdentifier, data: BufferSource): Promise<ArrayBuffer> };
}

/** Everything the sign-in module touches from outside. */
export interface OidcDeps {
  identity: IdentityArea;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  tokens: Pick<TokenStore, "loadOidcTokens" | "saveOidcTokens" | "clearOidcTokens">;
  crypto: CryptoArea;
  now: () => number;
}

/** A sign-in step that failed: cancelled, state mismatch, provider error or bad token response. */
export class OidcError extends Error {
  /** HTTP status of the token endpoint answer, when the error came from one. */
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

/** Token endpoint statuses that mean the refresh token is refused: only these sign the user out. */
const REFUSED_STATUSES: readonly number[] = [400, 401];

/** Base64url without padding, as PKCE and OAuth require. */
function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Random URL-safe string of n bytes of entropy (before encoding). */
function randomString(crypto: CryptoArea, n: number): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(n)));
}

/** Parses a token endpoint answer; throws OidcError when the access token is missing. */
async function parseTokenResponse(response: Response, now: number, previous: string | null): Promise<OidcTokens> {
  if (!response.ok) throw new OidcError(`token endpoint answered ${response.status}`, response.status);
  let answer: unknown;
  try {
    answer = await response.json();
  } catch {
    throw new OidcError("token endpoint answer is not JSON");
  }
  if (typeof answer !== "object" || answer === null) throw new OidcError("token endpoint answer is not an object");
  const body = answer as Record<string, unknown>;
  if (typeof body.access_token !== "string" || typeof body.expires_in !== "number") {
    throw new OidcError("token response lacks access_token or expires_in");
  }
  const refreshToken = typeof body.refresh_token === "string" ? body.refresh_token : previous;
  if (refreshToken === null) throw new OidcError("token response lacks refresh_token");
  return {
    accessToken: body.access_token,
    refreshToken,
    expiresAt: now + body.expires_in * 1000,
  };
}

/**
 * Posts a form to the token endpoint of the issuer with a timeout.
 * CORS, checked 2026-12-02 against a live Pocket ID: the token endpoint answers
 * Access-Control-Allow-Origin: *, and the form POST is a safelisted type, so no preflight runs.
 * No permission or manifest change was needed for this POST.
 */
async function postToken(deps: OidcDeps, settings: OidcSettings, form: Record<string, string>): Promise<Response> {
  return deps.fetch(`${settings.issuer}${OIDC_TOKEN_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: settings.clientId, ...form }).toString(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

/** Pocket ID session for the extension: sign in once, then keep the access token fresh. */
export class OidcSession {
  private inFlight: Promise<string | null> | null = null;

  constructor(private readonly deps: OidcDeps) {}

  /** Runs authorization code + PKCE through the browser with the given settings, then stores the tokens. */
  async signIn(settings: OidcSettings): Promise<void> {
    const { crypto, identity } = this.deps;
    const verifier = randomString(crypto, 32);
    const challenge = base64Url(
      new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
    );
    const state = randomString(crypto, 16);
    const redirectUri = identity.getRedirectURL();

    const authorize = new URL(`${settings.issuer}${OIDC_AUTHORIZE_PATH}`);
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: settings.clientId,
      redirect_uri: redirectUri,
      scope: OIDC_SCOPE,
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
    }).toString();

    let redirected: string | undefined;
    try {
      redirected = await identity.launchWebAuthFlow({ url: authorize.toString(), interactive: true });
    } catch (error) {
      // chrome.identity rejects when the user closes the window or the browser refuses the flow.
      throw new OidcError(`sign-in did not complete: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (redirected === undefined) throw new OidcError("sign-in was cancelled");
    let params: URLSearchParams;
    try {
      params = new URL(redirected).searchParams;
    } catch {
      throw new OidcError("redirect is not a URL");
    }
    if (params.get("error") !== null) throw new OidcError(`provider returned ${params.get("error")}`);
    if (params.get("state") !== state) throw new OidcError("state mismatch");
    const code = params.get("code");
    if (code === null) throw new OidcError("redirect lacks code");

    const response = await postToken(this.deps, settings, {
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    });
    const tokens = await parseTokenResponse(response, this.deps.now(), null);
    await this.deps.tokens.saveOidcTokens({ ...tokens, issuer: settings.issuer, clientId: settings.clientId });
  }

  /**
   * Returns the stored access token, or null when signed out. Near expiry a refresh starts in the
   * background; once the token has expired the caller waits for that refresh. A refresh the token
   * endpoint refuses signs out (clears the stored tokens) and returns null; other failures keep them.
   */
  async getAccessToken(): Promise<string | null> {
    const stored = await this.deps.tokens.loadOidcTokens();
    if (stored === null) return null;
    const now = this.deps.now();
    if (now < stored.expiresAt - OIDC_REFRESH_LEEWAY_MS) return stored.accessToken;
    const refreshed = this.refresh(stored);
    if (now < stored.expiresAt) return stored.accessToken;
    return refreshed;
  }

  /**
   * Forces a refresh, for a 401 from the core. Resolves the new access token, or null when signed out,
   * when the refresh was refused (the stored tokens are then cleared) or when it failed for another
   * reason (the tokens are kept); see doRefresh.
   */
  async refreshNow(): Promise<string | null> {
    const stored = await this.deps.tokens.loadOidcTokens();
    if (stored === null) return null;
    return this.refresh(stored);
  }

  /** Shares one refresh between callers: a second call while one runs gets the same promise. */
  private refresh(stored: OidcTokens): Promise<string | null> {
    if (this.inFlight === null) {
      this.inFlight = this.doRefresh(stored).finally(() => {
        this.inFlight = null;
      });
    }
    return this.inFlight;
  }

  /**
   * Never rejects. The stored tokens are cleared only when the token endpoint refuses the refresh
   * token (400 or 401) or the set has no issuer and client id (saved before they were kept, so it
   * can never refresh). Any other failure (network, timeout, 5xx, bad body) keeps the tokens and
   * resolves null: a 401 from the core must not get back the token the core just refused.
   */
  private async doRefresh(stored: OidcTokens): Promise<string | null> {
    try {
      // A refresh that finished after the caller loaded `stored` already rotated the refresh token;
      // posting the old one again would fail and sign the user out. Use the saved tokens instead.
      const current = await this.deps.tokens.loadOidcTokens();
      if (current === null) return null;
      if (current.refreshToken !== stored.refreshToken) return current.accessToken;
      if (stored.issuer === undefined || stored.clientId === undefined) {
        await this.deps.tokens.clearOidcTokens();
        return null;
      }
      const settings: OidcSettings = { issuer: stored.issuer, clientId: stored.clientId };
      const response = await postToken(this.deps, settings, {
        grant_type: "refresh_token",
        refresh_token: stored.refreshToken,
      });
      const tokens = await parseTokenResponse(response, this.deps.now(), stored.refreshToken);
      await this.deps.tokens.saveOidcTokens({ ...tokens, issuer: settings.issuer, clientId: settings.clientId });
      return tokens.accessToken;
    } catch (error) {
      if (error instanceof OidcError && error.status !== undefined && REFUSED_STATUSES.includes(error.status)) {
        await this.deps.tokens.clearOidcTokens();
        return null;
      }
      // Offline, timeout or server error: the refresh token may still be good, so keep the tokens.
      // No token is returned here: getAccessToken serves the stored one while it is still valid.
      return null;
    }
  }
}
