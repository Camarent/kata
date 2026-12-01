import { describe, expect, it } from "vitest";
import { OidcError, OidcSession, type OidcDeps } from "../src/oidcAuth";
import { OIDC_REFRESH_LEEWAY_MS, OIDC_TOKEN_PATH } from "../src/config";
import type { OidcSettings } from "../src/oidcSettings";
import { TokenStore, type StorageArea } from "../src/tokenStore";

const REDIRECT = "https://extension-id.chromiumapp.org/cb";
/** The issuer and client id the core served for this sign-in. */
const SETTINGS: OidcSettings = { issuer: "https://pocket-id.test", clientId: "kata-ext" };

/** In-memory stand-in for chrome.storage.local. */
function memoryArea(): StorageArea {
  const data: Record<string, unknown> = {};
  return {
    async get(key: string) {
      return key in data ? { [key]: data[key] } : {};
    },
    async set(items: Record<string, unknown>) {
      Object.assign(data, items);
    },
    async remove(key: string) {
      delete data[key];
    },
  };
}

/** A token endpoint answer with the given expiry in seconds. */
function tokenReply(accessToken: string, expiresIn = 3600, refreshToken?: string): Response {
  const body: Record<string, unknown> = { access_token: accessToken, expires_in: expiresIn };
  if (refreshToken !== undefined) body.refresh_token = refreshToken;
  return new Response(JSON.stringify(body), { status: 200 });
}

interface Harness {
  session: OidcSession;
  tokens: TokenStore;
  launches: string[];
  posts: URLSearchParams[];
  clock: { t: number };
  /** Sets what the next launchWebAuthFlow returns; default is a valid redirect. */
  redirect: { value: string | undefined | ((url: URL) => string | undefined) };
  /** Answers the next token request. */
  answer: { next: () => Response | Promise<Response> };
}

function harness(): Harness {
  const tokens = new TokenStore(memoryArea());
  const launches: string[] = [];
  const posts: URLSearchParams[] = [];
  const clock = { t: 1_000_000 };
  const redirect: Harness["redirect"] = { value: undefined };
  const answer: Harness["answer"] = { next: () => tokenReply("access-1", 3600, "refresh-1") };
  const deps: OidcDeps = {
    identity: {
      getRedirectURL: () => REDIRECT,
      async launchWebAuthFlow({ url }) {
        launches.push(url);
        const authorize = new URL(url);
        if (typeof redirect.value === "function") return redirect.value(authorize);
        if (redirect.value !== undefined) return redirect.value;
        const state = authorize.searchParams.get("state") ?? "";
        return `${REDIRECT}?code=auth-code&state=${state}`;
      },
    },
    async fetch(url, init) {
      expect(url).toBe(`${SETTINGS.issuer}${OIDC_TOKEN_PATH}`);
      posts.push(new URLSearchParams(String(init.body)));
      return answer.next();
    },
    tokens,
    crypto: globalThis.crypto,
    now: () => clock.t,
  };
  return {
    session: new OidcSession(deps),
    tokens,
    launches,
    posts,
    clock,
    redirect,
    answer,
  };
}

describe("OidcSession.signIn", () => {
  it("runs authorization code with PKCE S256 and stores the tokens", async () => {
    const h = harness();
    await h.session.signIn(SETTINGS);

    const authorize = new URL(h.launches[0]);
    expect(authorize.origin + authorize.pathname).toBe(`${SETTINGS.issuer}/authorize`);
    expect(authorize.searchParams.get("client_id")).toBe(SETTINGS.clientId);
    expect(authorize.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorize.searchParams.get("response_type")).toBe("code");

    const exchange = h.posts[0];
    expect(exchange.get("grant_type")).toBe("authorization_code");
    expect(exchange.get("code")).toBe("auth-code");
    expect(exchange.get("redirect_uri")).toBe(REDIRECT);
    const verifier = exchange.get("code_verifier") ?? "";
    expect(verifier.length).toBeGreaterThanOrEqual(43);

    const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
    const expectedChallenge = btoa(String.fromCharCode(...digest))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(authorize.searchParams.get("code_challenge")).toBe(expectedChallenge);

    expect(await h.session.getAccessToken()).toBe("access-1");
    expect(await h.tokens.loadOidcTokens()).toEqual({
      accessToken: "access-1",
      refreshToken: "refresh-1",
      expiresAt: 1_000_000 + 3600 * 1000,
      issuer: SETTINGS.issuer,
      clientId: SETTINGS.clientId,
    });
  });

  it("posts the token exchange with the settings client id", async () => {
    const h = harness();
    await h.session.signIn(SETTINGS);
    expect(h.posts[0].get("client_id")).toBe(SETTINGS.clientId);
  });

  it("rejects a redirect whose state does not match and stores nothing", async () => {
    const h = harness();
    h.redirect.value = `${REDIRECT}?code=auth-code&state=forged`;
    await expect(h.session.signIn(SETTINGS)).rejects.toBeInstanceOf(OidcError);
    expect(h.posts).toHaveLength(0);
    expect(await h.tokens.loadOidcTokens()).toBeNull();
  });

  it("rejects a flow that returns no redirect", async () => {
    const h = harness();
    h.redirect.value = (): undefined => undefined;
    await expect(h.session.signIn(SETTINGS)).rejects.toThrow("cancelled");
  });

  it("rejects with OidcError when chrome.identity rejects the flow", async () => {
    const h = harness();
    h.redirect.value = (): undefined => {
      throw new Error("The user did not approve access.");
    };
    await expect(h.session.signIn(SETTINGS)).rejects.toBeInstanceOf(OidcError);
    expect(h.posts).toHaveLength(0);
  });

  it("rejects a redirect that is not a URL with OidcError", async () => {
    const h = harness();
    h.redirect.value = "not a url";
    await expect(h.session.signIn(SETTINGS)).rejects.toBeInstanceOf(OidcError);
    expect(h.posts).toHaveLength(0);
  });
});

describe("OidcSession.getAccessToken", () => {
  it("returns null when signed out", async () => {
    const h = harness();
    expect(await h.session.getAccessToken()).toBeNull();
  });

  it("returns the stored token without a request while it is fresh", async () => {
    const h = harness();
    await h.session.signIn(SETTINGS);
    h.clock.t += 1000;
    expect(await h.session.getAccessToken()).toBe("access-1");
    expect(h.posts).toHaveLength(1);
  });

  it("refreshes in the background near expiry, with one refresh in flight", async () => {
    const h = harness();
    await h.session.signIn(SETTINGS);
    h.answer.next = () => tokenReply("access-2", 3600);
    h.clock.t += 3600 * 1000 - OIDC_REFRESH_LEEWAY_MS + 1;

    const [a, b] = await Promise.all([h.session.getAccessToken(), h.session.getAccessToken()]);
    expect(a).toBe("access-1");
    expect(b).toBe("access-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.posts.filter((p) => p.get("grant_type") === "refresh_token")).toHaveLength(1);
    expect((await h.tokens.loadOidcTokens())?.accessToken).toBe("access-2");
    expect((await h.tokens.loadOidcTokens())?.refreshToken).toBe("refresh-1");
  });

  it("waits for the refresh once the access token has expired", async () => {
    const h = harness();
    await h.session.signIn(SETTINGS);
    h.answer.next = () => tokenReply("access-3", 3600, "refresh-3");
    h.clock.t += 3600 * 1000 + 1;
    expect(await h.session.getAccessToken()).toBe("access-3");
    expect((await h.tokens.loadOidcTokens())?.refreshToken).toBe("refresh-3");
  });

  it("refreshNow refreshes even while the access token is fresh", async () => {
    const h = harness();
    await h.session.signIn(SETTINGS);
    h.answer.next = () => tokenReply("access-4", 3600, "refresh-4");
    expect(await h.session.refreshNow()).toBe("access-4");
    expect(h.posts.filter((p) => p.get("grant_type") === "refresh_token")).toHaveLength(1);
    expect((await h.tokens.loadOidcTokens())?.refreshToken).toBe("refresh-4");
  });

  it("refresh posts with the stored client id and keeps the stored settings", async () => {
    const h = harness();
    await h.session.signIn(SETTINGS);
    h.answer.next = () => tokenReply("access-5", 3600, "refresh-5");
    expect(await h.session.refreshNow()).toBe("access-5");
    const refresh = h.posts.find((p) => p.get("grant_type") === "refresh_token");
    expect(refresh?.get("client_id")).toBe(SETTINGS.clientId);
    const stored = await h.tokens.loadOidcTokens();
    expect(stored?.issuer).toBe(SETTINGS.issuer);
    expect(stored?.clientId).toBe(SETTINGS.clientId);
  });

  it("refresh of a set stored without the settings signs out without a request", async () => {
    const h = harness();
    await h.tokens.saveOidcTokens({ accessToken: "old", refreshToken: "refresh-old", expiresAt: h.clock.t + 3600 * 1000 });
    expect(await h.session.refreshNow()).toBeNull();
    expect(h.posts).toHaveLength(0);
    expect(await h.tokens.loadOidcTokens()).toBeNull();
  });

  it("refreshNow resolves null and posts nothing when signed out", async () => {
    const h = harness();
    expect(await h.session.refreshNow()).toBeNull();
    expect(h.posts).toHaveLength(0);
  });

  it("signs out when the refresh fails", async () => {
    const h = harness();
    await h.session.signIn(SETTINGS);
    h.answer.next = () => new Response("nope", { status: 400 });
    h.clock.t += 3600 * 1000 + 1;
    expect(await h.session.getAccessToken()).toBeNull();
    expect(await h.tokens.loadOidcTokens()).toBeNull();
  });

  it("uses the tokens another refresh saved after the caller loaded them, without posting", async () => {
    const h = harness();
    await h.session.signIn(SETTINGS);
    const stale = await h.tokens.loadOidcTokens();
    if (stale === null) throw new Error("sign-in did not store tokens");
    h.clock.t += 3600 * 1000 + 1;
    // A refresh that finished after the caller read `stale`: it rotated the refresh token.
    await h.tokens.saveOidcTokens({ accessToken: "access-4", refreshToken: "refresh-4", expiresAt: h.clock.t + 3600 * 1000 });
    // The caller's first read returns the stale snapshot; later reads see the saved tokens.
    let reads = 0;
    const tokens: OidcDeps["tokens"] = {
      loadOidcTokens: async () => (reads++ === 0 ? stale : h.tokens.loadOidcTokens()),
      saveOidcTokens: (t) => h.tokens.saveOidcTokens(t),
      clearOidcTokens: () => h.tokens.clearOidcTokens(),
    };
    const session = new OidcSession({
      identity: { getRedirectURL: () => REDIRECT, launchWebAuthFlow: async () => undefined },
      fetch: async () => new Response("invalid_grant", { status: 400 }),
      tokens,
      crypto: globalThis.crypto,
      now: () => h.clock.t,
    });
    expect(await session.getAccessToken()).toBe("access-4");
    expect(h.posts).toHaveLength(1);
    expect((await h.tokens.loadOidcTokens())?.accessToken).toBe("access-4");
  });
});
