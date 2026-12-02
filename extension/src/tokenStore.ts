import type { Session } from "./types";

/** Storage key holding the whole session as one value. */
const SESSION_KEY = "kata.session";

/** Storage key holding the OIDC token set as one value. */
export const OIDC_KEY = "kata.oidc";

/**
 * OIDC token set kept after sign-in. expiresAt is epoch milliseconds. Never log these values.
 * issuer and clientId are the settings the core served at sign-in, kept for refresh; sets saved
 * before they were stored lack them, and a refresh of such a set signs out.
 */
export interface OidcTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  issuer?: string;
  clientId?: string;
}

/** Subset of chrome.storage.local used here; injected so tests can fake it. */
export interface StorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

/** True when value has the Session shape (the base URL is a string). */
function isSession(value: unknown): value is Session {
  if (typeof value !== "object" || value === null) return false;
  return typeof (value as Record<string, unknown>).baseUrl === "string";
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

/** Keeps the local kata session (base URL) and the OIDC tokens in extension storage. */
export class TokenStore {
  constructor(private readonly area: StorageArea) {}

  /** Writes the session, replacing any earlier one. */
  async saveSession(session: Session): Promise<void> {
    await this.area.set({
      [SESSION_KEY]: { baseUrl: session.baseUrl },
    });
  }

  /** Returns the stored session, or null when none is stored or the value is malformed. */
  async loadSession(): Promise<Session | null> {
    const items = await this.area.get(SESSION_KEY);
    const value = items[SESSION_KEY];
    return isSession(value) ? { baseUrl: value.baseUrl } : null;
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
        issuer: tokens.issuer,
        clientId: tokens.clientId,
      },
    });
  }

  /** Returns the stored OIDC tokens, or null when none is stored or the value is malformed. */
  async loadOidcTokens(): Promise<OidcTokens | null> {
    const items = await this.area.get(OIDC_KEY);
    const value = items[OIDC_KEY];
    if (!isOidcTokens(value)) return null;
    const tokens: OidcTokens = { accessToken: value.accessToken, refreshToken: value.refreshToken, expiresAt: value.expiresAt };
    if (typeof value.issuer === "string") tokens.issuer = value.issuer;
    if (typeof value.clientId === "string") tokens.clientId = value.clientId;
    return tokens;
  }

  /** Removes the stored OIDC tokens (sign-out). */
  async clearOidcTokens(): Promise<void> {
    await this.area.remove(OIDC_KEY);
  }
}
