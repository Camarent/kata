import { describe, expect, it, vi } from "vitest";
import type { FetchFn } from "../src/poster";
import {
  createTokenSource,
  loadSecret,
  REFRESH_MARGIN_MS,
  sendWithToken,
  type OidcSettings,
  type TokenSource,
} from "../src/oidc";

const settings: OidcSettings = {
  tokenUrl: "http://idp.test/token",
  clientId: "editor",
  scope: "kata:editor",
  secretEnv: "KATA_SECRET",
  secretFile: "",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

// Each token request gets the next token; `expiresIn` is the lifetime the endpoint grants.
function tokenEndpoint(expiresIn = 3600) {
  let n = 0;
  return vi.fn((_input: string, _init: RequestInit) => {
    n++;
    return Promise.resolve(json({ access_token: `tok-${n}`, expires_in: expiresIn }));
  });
}

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe("createTokenSource", () => {
  it("posts a client-credentials form to the token endpoint with the secret", async () => {
    const fetchFn = tokenEndpoint();
    const tokens = createTokenSource(settings, { fetchFn, now: () => 0, secret: () => "s3cret" });

    expect(await tokens.get()).toBe("tok-1");

    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe("http://idp.test/token");
    expect(init.method).toBe("POST");
    const form = new URLSearchParams(String(init.body));
    expect(form.get("grant_type")).toBe("client_credentials");
    expect(form.get("client_id")).toBe("editor");
    expect(form.get("scope")).toBe("kata:editor");
    expect(form.get("client_secret")).toBe("s3cret");
  });

  it("serves the cached token while it is fresh, without a second request", async () => {
    const fetchFn = tokenEndpoint(3600);
    const time = clock();
    const tokens = createTokenSource(settings, { fetchFn, now: time.now, secret: () => "s3cret" });

    await tokens.get();
    time.advance(60_000);

    expect(await tokens.get()).toBe("tok-1");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("asks again once the token is within the refresh margin of its expiry", async () => {
    const fetchFn = tokenEndpoint(3600);
    const time = clock();
    const tokens = createTokenSource(settings, { fetchFn, now: time.now, secret: () => "s3cret" });

    await tokens.get();
    time.advance(3600 * 1000 - REFRESH_MARGIN_MS);

    expect(await tokens.get()).toBe("tok-2");
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("shares one token request between concurrent callers", async () => {
    const fetchFn = tokenEndpoint();
    const tokens = createTokenSource(settings, { fetchFn, now: () => 0, secret: () => "s3cret" });

    const [a, b] = await Promise.all([tokens.get(), tokens.get()]);

    expect([a, b]).toEqual(["tok-1", "tok-1"]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("drops the cache on invalidate so the next get asks again", async () => {
    const fetchFn = tokenEndpoint();
    const tokens = createTokenSource(settings, { fetchFn, now: () => 0, secret: () => "s3cret" });

    await tokens.get();
    tokens.invalidate();

    expect(await tokens.get()).toBe("tok-2");
  });

  it("throws, and caches nothing, when the token endpoint refuses", async () => {
    const fetchFn: FetchFn = vi.fn(() => Promise.resolve(json({ error: "invalid_client" }, 401)));
    const tokens = createTokenSource(settings, { fetchFn, now: () => 0, secret: () => "s3cret" });

    await expect(tokens.get()).rejects.toThrow("token request failed: HTTP 401");
    await expect(tokens.get()).rejects.toThrow("token request failed: HTTP 401");
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("throws when the token answer carries no access_token", async () => {
    const fetchFn: FetchFn = () => Promise.resolve(json({ expires_in: 60 }));
    const tokens = createTokenSource(settings, { fetchFn, now: () => 0, secret: () => "s3cret" });

    await expect(tokens.get()).rejects.toThrow("token answer has no access_token");
  });

  it("fails without a request when the secret cannot be read", async () => {
    const fetchFn = tokenEndpoint();
    const tokens = createTokenSource(settings, {
      fetchFn,
      now: () => 0,
      secret: () => {
        throw new Error("client secret env var KATA_SECRET is not set");
      },
    });

    await expect(tokens.get()).rejects.toThrow("KATA_SECRET is not set");
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe("sendWithToken", () => {
  function fakeTokens(): TokenSource & { invalidations: number } {
    let n = 0;
    const source = {
      invalidations: 0,
      get: () => Promise.resolve(`tok-${++n}`),
      invalidate() {
        source.invalidations++;
      },
    };
    return source;
  }

  it("sends once with the current token when the answer is not 401", async () => {
    const tokens = fakeTokens();
    const send = vi.fn((_token: string) => Promise.resolve(json({ ok: true })));

    const response = await sendWithToken(tokens, send);

    expect(response.status).toBe(200);
    expect(send.mock.calls).toEqual([["tok-1"]]);
    expect(tokens.invalidations).toBe(0);
  });

  it("on a 401 drops the token and retries once with a fresh one", async () => {
    const tokens = fakeTokens();
    const send = vi.fn((_token: string) =>
      Promise.resolve(send.mock.calls.length === 1 ? json({}, 401) : json({ ok: true })),
    );

    const response = await sendWithToken(tokens, send);

    expect(response.status).toBe(200);
    expect(send.mock.calls).toEqual([["tok-1"], ["tok-2"]]);
    expect(tokens.invalidations).toBe(1);
  });

  it("returns the second 401 without a third attempt", async () => {
    const tokens = fakeTokens();
    const send = vi.fn((_token: string) => Promise.resolve(json({}, 401)));

    const response = await sendWithToken(tokens, send);

    expect(response.status).toBe(401);
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe("loadSecret", () => {
  it("reads the secret from the env var named in the settings", () => {
    expect(loadSecret(settings, { KATA_SECRET: "s3cret" }, () => "")).toBe("s3cret");
  });

  it("reads the secret from the secret file when no env var is named, trimming the newline", () => {
    const readFile = vi.fn((_path: string) => "s3cret\n");
    const fileSettings = { ...settings, secretEnv: "", secretFile: "/run/secrets/kata" };

    expect(loadSecret(fileSettings, {}, readFile)).toBe("s3cret");
    expect(readFile).toHaveBeenCalledWith("/run/secrets/kata");
  });

  it("throws when the named env var is unset or empty", () => {
    expect(() => loadSecret(settings, {}, () => "")).toThrow("client secret env var KATA_SECRET is not set");
    expect(() => loadSecret(settings, { KATA_SECRET: "" }, () => "")).toThrow("is not set");
  });

  it("throws when the secret file is empty", () => {
    const fileSettings = { ...settings, secretEnv: "", secretFile: "/run/secrets/kata" };

    expect(() => loadSecret(fileSettings, {}, () => "\n")).toThrow("is empty");
  });

  it("throws when neither env var nor secret file is configured", () => {
    const none = { ...settings, secretEnv: "", secretFile: "" };

    expect(() => loadSecret(none, {}, () => "")).toThrow("no client secret configured");
  });
});
