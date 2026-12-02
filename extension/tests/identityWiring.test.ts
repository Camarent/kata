import { describe, expect, it, vi } from "vitest";
import type { ChromeLike } from "../src/messages";
import { createBackend } from "../src/backgroundBackend";
import type { StorageArea } from "../src/tokenStore";

/** In-memory storage area with the StorageArea shape. */
function memoryArea(): StorageArea {
  const items = new Map<string, unknown>();
  return {
    async get(key) {
      return items.has(key) ? { [key]: items.get(key) } : {};
    },
    async set(values) {
      for (const [key, value] of Object.entries(values)) items.set(key, value);
    },
    async remove(key) {
      items.delete(key);
    },
  };
}

/** chrome.identity fake: the redirect carries the code and the state of the request; the spy records each launch. */
function signInIdentity() {
  const launchWebAuthFlow = vi.fn(
    async ({ url }: { url: string; interactive: boolean }) =>
      `https://ext.test/cb?code=C1&state=${new URL(url).searchParams.get("state")}`,
  );
  return {
    launchWebAuthFlow,
    identity: {
      getRedirectURL: () => "https://ext.test/cb",
      launchWebAuthFlow,
    },
  };
}

/** Fake Pocket ID and core for sign-in: the health probe, the core's OIDC settings and the token endpoint. */
function signInFetch() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/v1/health/deep")) return new Response(JSON.stringify({ status: "ok", checks: {} }), { status: 200 });
    if (url.endsWith("/v1/oidc/extension-settings")) {
      return new Response(JSON.stringify({ issuer: "https://pocket-id.test", client_id: "kata-ext" }), { status: 200 });
    }
    return new Response(JSON.stringify({ access_token: "acc-new", refresh_token: "ref-new", expires_in: 3600 }), {
      status: 200,
    });
  }) as unknown as typeof fetch;
}

/** Api object with the identity area and a no-op scripting area (sign-in re-registers the bridge). */
function apiWith(identity: unknown): ChromeLike {
  const scripting = {
    async registerContentScripts() {},
    async unregisterContentScripts() {},
  };
  return { identity, scripting } as unknown as ChromeLike;
}

const input = { baseUrl: "https://kata.lan:9000/base/" };

/** Api shapes that carry the same identity area: chrome-shaped (the global chrome) and browser-shaped (a browser namespace with extra members). */
const apiShapes: [string, (identity: unknown) => ChromeLike][] = [
  ["chrome-shaped", (identity) => apiWith(identity)],
  ["browser-shaped", (identity) => ({ ...apiWith(identity), namespace: "browser" }) as unknown as ChromeLike],
];

describe("createBackend identity wiring", () => {
  it.each(apiShapes)("sign-in launches the supplied identity, not NO_IDENTITY (%s api)", async (_name, shape) => {
    const fake = signInIdentity();
    const area = memoryArea();
    const backend = createBackend(shape(fake.identity), area, signInFetch());
    await backend.signIn(input);
    expect(fake.launchWebAuthFlow).toHaveBeenCalledTimes(1);
    expect(await area.get("kata.session")).toEqual({
      "kata.session": { baseUrl: "https://kata.lan:9000/base" },
    });
  });

  it("api without identity: sign-in rejects with 'chrome.identity is not available'", async () => {
    const backend = createBackend(apiWith(undefined), memoryArea(), signInFetch());
    await expect(backend.signIn(input)).rejects.toThrow("chrome.identity is not available");
  });

  it("core without the settings endpoint: sign-in rejects with the settings error and launches nothing", async () => {
    const fake = signInIdentity();
    const area = memoryArea();
    const fetchImpl = settingsFetch(() => new Response("not found", { status: 404 }));
    const backend = createBackend(apiWith(fake.identity), area, fetchImpl);
    await expect(backend.signIn(input)).rejects.toThrow("core does not serve OIDC settings (404)");
    expect(fake.launchWebAuthFlow).not.toHaveBeenCalled();
    expect(await area.get("kata.session")).toEqual({});
  });

  it("unsafe issuer from the core: sign-in is refused before the browser flow starts", async () => {
    const fake = signInIdentity();
    const area = memoryArea();
    const fetchImpl = settingsFetch(() => new Response(JSON.stringify({ issuer: "http://pocket.example", client_id: "kata-ext" }), { status: 200 }));
    const backend = createBackend(apiWith(fake.identity), area, fetchImpl);
    await expect(backend.signIn(input)).rejects.toThrow("OIDC issuer must use https");
    expect(fake.launchWebAuthFlow).not.toHaveBeenCalled();
    expect(await area.get("kata.oidc")).toEqual({});
  });
});

/** Fake core: the health probe is ok, the settings endpoint answers with `settings`, the token endpoint is never reached. */
function settingsFetch(settings: () => Response) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/v1/health/deep")) return new Response(JSON.stringify({ status: "ok", checks: {} }), { status: 200 });
    return settings();
  }) as unknown as typeof fetch;
}
