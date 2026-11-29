import type { Session } from "./types";

/** Storage key holding the whole session as one value. */
const SESSION_KEY = "kata.session";

/** Storage key holding the OIDC token set as one value. */
const OIDC_KEY = "kata.oidc";

/** OIDC token set kept after sign-in. expiresAt is epoch milliseconds. Never log these values. */
export interface OidcTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

/** Subset of chrome.storage.local used here; injected so tests can fake it. */
export interface StorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

/** True when value has the Session shape (both fields are strings). */
function isSession(value: unknown): value is Session {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.baseUrl === "string" && typeof v.token === "string";
}

/** True when value has the OidcTokens shape (strings for both tokens, finite expiry). */
function isOidcTokens(value: unknown): value is OidcTokens {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.accessToken === "string" &&
    typeof v.refreshToken === "string" &&
    typeof v.expiresAt === "number" &&
    Number.isFinite(v.expiresAt)
  );
}

/** Keeps the local kata session (base URL and token) in extension storage. */
export class TokenStore {
  constructor(private readonly area: StorageArea) {}

  /** Writes the session, replacing any earlier one. Never logs the token. */
  async saveSession(session: Session): Promise<void> {
    await this.area.set({
      [SESSION_KEY]: { baseUrl: session.baseUrl, token: session.token },
    });
  }

  /** Returns the stored session, or null when none is stored or the value is malformed. */
  async loadSession(): Promise<Session | null> {
    const items = await this.area.get(SESSION_KEY);
    const value = items[SESSION_KEY];
    return isSession(value) ? { baseUrl: value.baseUrl, token: value.token } : null;
  }

  /** Removes the stored session. */
  async clearSession(): Promise<void> {
    await this.area.remove(SESSION_KEY);
  }

  /** Writes the OIDC token set, replacing any earlier one. Never logs the tokens. */
  async saveOidcTokens(tokens: OidcTokens): Promise<void> {
    await this.area.set({
      [OIDC_KEY]: {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAt: tokens.expiresAt,
      },
    });
  }

  /** Returns the stored OIDC tokens, or null when none is stored or the value is malformed. */
  async loadOidcTokens(): Promise<OidcTokens | null> {
    const items = await this.area.get(OIDC_KEY);
    const value = items[OIDC_KEY];
    return isOidcTokens(value)
      ? { accessToken: value.accessToken, refreshToken: value.refreshToken, expiresAt: value.expiresAt }
      : null;
  }

  /** Removes the stored OIDC tokens (sign-out). */
  async clearOidcTokens(): Promise<void> {
    await this.area.remove(OIDC_KEY);
  }
}
