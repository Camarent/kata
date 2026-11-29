// Client-credentials token for calls to core. The editor asks the token endpoint for an access
// token, keeps it until shortly before it expires, and asks again once after a 401. The client
// secret comes from an env var or a secret file named in the settings; the settings hold only the
// names, never the secret. The clock and the secret reader are injected (tests pass plain functions).
import type { FetchFn } from "./poster";

export interface OidcSettings {
  tokenUrl: string;
  clientId: string;
  scope: string;
  secretEnv: string;
  secretFile: string;
}

export interface TokenSource {
  get(): Promise<string>;
  invalidate(): void;
}

export interface TokenDeps {
  fetchFn: FetchFn;
  now: () => number; // milliseconds since the epoch
  secret: () => string;
}

export type Env = Readonly<Record<string, string | undefined>>;

// Refresh this long before the token expires, so a request never leaves with a stale token.
export const REFRESH_MARGIN_MS = 30_000;

// Reads the client secret named by the settings: the env var first, then the secret file.
// Throws when neither names a value, so a missing secret fails the call instead of sending none.
export function loadSecret(settings: OidcSettings, env: Env, readFile: (path: string) => string): string {
  if (settings.secretEnv !== "") {
    const value = env[settings.secretEnv];
    if (value === undefined || value === "") {
      throw new Error(`client secret env var ${settings.secretEnv} is not set`);
    }
    return value;
  }
  if (settings.secretFile !== "") {
    const value = readFile(settings.secretFile).trim();
    if (value === "") {
      throw new Error(`client secret file ${settings.secretFile} is empty`);
    }
    return value;
  }
  throw new Error("no client secret configured: set kata.oidcSecretEnv or kata.oidcSecretFile");
}

// Keeps one access token. get() returns the cached token while it is fresh, else asks the token
// endpoint; concurrent callers share one request. invalidate() drops the cache (after a 401).
export function createTokenSource(settings: OidcSettings, deps: TokenDeps): TokenSource {
  let cached: { token: string; expiresAt: number } | undefined;
  let pending: Promise<string> | undefined;

  async function fetchToken(): Promise<{ token: string; expiresAt: number }> {
    const issued = deps.now();
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: settings.clientId,
      client_secret: deps.secret(),
      scope: settings.scope,
    });
    const response = await deps.fetchFn(settings.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    if (response.status !== 200) {
      throw new Error(`token request failed: HTTP ${response.status}`);
    }
    const answer = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof answer.access_token !== "string" || answer.access_token === "") {
      throw new Error("token answer has no access_token");
    }
    if (typeof answer.expires_in !== "number") {
      throw new Error("token answer has no expires_in");
    }
    return { token: answer.access_token, expiresAt: issued + answer.expires_in * 1000 };
  }

  return {
    async get(): Promise<string> {
      if (cached !== undefined && deps.now() < cached.expiresAt - REFRESH_MARGIN_MS) {
        return cached.token;
      }
      if (pending === undefined) {
        pending = fetchToken().then(
          (fresh) => {
            cached = fresh;
            pending = undefined;
            return fresh.token;
          },
          (err: unknown) => {
            pending = undefined;
            throw err;
          },
        );
      }
      return pending;
    },
    invalidate(): void {
      cached = undefined;
    },
  };
}

// Sends one request with the current token. A 401 drops the token, fetches a new one and sends
// the request once more; a second 401 is returned to the caller.
export async function sendWithToken(
  tokens: TokenSource,
  send: (token: string) => Promise<Response>,
): Promise<Response> {
  const first = await send(await tokens.get());
  if (first.status !== 401) {
    return first;
  }
  tokens.invalidate();
  return send(await tokens.get());
}
