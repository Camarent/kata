import { describe, expect, it, vi } from "vitest";
import { DEFAULT_LOCAL_MODEL_SETTINGS, type LocalModelSettings } from "../src/localModel";
import {
  LOOPBACK_ORIGIN_PATTERNS,
  hasHostPermission,
  loopbackOriginPattern,
  onLoopbackPermissionClick,
  originPattern,
  requestHostPermission,
  requestLoopbackPermission,
  type HostPermissionsApi,
  type LoopbackPermissionsApi,
} from "../src/localModelPermission";

/** Settings for one host; every other field keeps its default. */
function settingsFor(host: string, scheme: LocalModelSettings["scheme"] = "http"): LocalModelSettings {
  return { ...DEFAULT_LOCAL_MODEL_SETTINGS, host, scheme };
}

/** Fake host permissions API: `granted` is what contains() reports; grant decides request(). */
function fakeHostPermissions(grant: boolean, granted: boolean) {
  const request = vi.fn((_request: { origins: string[] }) => Promise.resolve(grant));
  const contains = vi.fn((_request: { origins: string[] }) => Promise.resolve(granted));
  const api: HostPermissionsApi = { request, contains };
  return { api, request, contains };
}

/** Fake permissions API: records each request and grants it when `grant` is true. */
function fakePermissions(grant: boolean) {
  const request = vi.fn((_request: { origins: string[] }) => Promise.resolve(grant));
  const api: LoopbackPermissionsApi = { request };
  return { api, request };
}

describe("loopbackOriginPattern", () => {
  it.each([
    ["127.0.0.1", "http://127.0.0.1/*"],
    ["localhost", "http://localhost/*"],
    ["::1", "http://[::1]/*"],
    ["[::1]", "http://[::1]/*"],
  ])("maps %s to %s", (host, pattern) => {
    expect(loopbackOriginPattern(host)).toBe(pattern);
  });

  it.each(["example.org", "192.168.1.5", "0.0.0.0", ""])("returns null for non-loopback %s", (host) => {
    expect(loopbackOriginPattern(host)).toBeNull();
  });
});

describe("originPattern", () => {
  it.each([
    ["example.org", "http", "http://example.org/*"],
    ["example.org", "https", "https://example.org/*"],
    ["192.168.1.5", "http", "http://192.168.1.5/*"],
    ["::1", "http", "http://[::1]/*"],
    ["[2001:db8::1]", "https", "https://[2001:db8::1]/*"],
    ["127.0.0.1", "http", "http://127.0.0.1/*"],
  ] as const)("maps %s over %s to %s", (host, scheme, pattern) => {
    expect(originPattern(settingsFor(host, scheme))).toBe(pattern);
  });
});

describe("requestHostPermission", () => {
  it("requests exactly the settings' origin and resolves to the grant", async () => {
    const { api, request } = fakeHostPermissions(true, false);
    await expect(requestHostPermission(api, settingsFor("example.org", "https"))).resolves.toBe(true);
    expect(request).toHaveBeenCalledWith({ origins: ["https://example.org/*"] });
  });

  it("sends the request before the first await, inside the gesture's call stack", () => {
    const { api, request } = fakeHostPermissions(true, false);
    void requestHostPermission(api, settingsFor("example.org"));
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe("hasHostPermission", () => {
  it("is true for loopback without asking the browser", async () => {
    const { api, request, contains } = fakeHostPermissions(false, false);
    await expect(hasHostPermission(api, settingsFor("localhost"))).resolves.toBe(true);
    expect(contains).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it("asks contains() for the settings' origin when the host is not loopback", async () => {
    const { api, contains } = fakeHostPermissions(false, true);
    await expect(hasHostPermission(api, settingsFor("example.org", "https"))).resolves.toBe(true);
    expect(contains).toHaveBeenCalledWith({ origins: ["https://example.org/*"] });
  });

  it("is false for a non-loopback host the user has not granted", async () => {
    const { api } = fakeHostPermissions(true, false);
    await expect(hasHostPermission(api, settingsFor("example.org"))).resolves.toBe(false);
  });
});

describe("requestLoopbackPermission", () => {
  it("requests the loopback origin pattern and resolves to the grant", async () => {
    const { api, request } = fakePermissions(true);
    await expect(requestLoopbackPermission(api, "127.0.0.1")).resolves.toBe(true);
    expect(request).toHaveBeenCalledWith({ origins: ["http://127.0.0.1/*"] });
  });

  it("resolves false when the user denies", async () => {
    const { api } = fakePermissions(false);
    await expect(requestLoopbackPermission(api, "localhost")).resolves.toBe(false);
  });

  it("never requests for a non-loopback host", async () => {
    const { api, request } = fakePermissions(true);
    await expect(requestLoopbackPermission(api, "example.org")).resolves.toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it("only ever asks for patterns the manifest lists", async () => {
    const { api, request } = fakePermissions(true);
    for (const host of ["127.0.0.1", "localhost", "::1"]) {
      await requestLoopbackPermission(api, host);
    }
    const asked = request.mock.calls.flatMap((call) => call[0].origins);
    expect(asked).toHaveLength(3);
    for (const origin of asked) {
      expect(LOOPBACK_ORIGIN_PATTERNS).toContain(origin);
    }
  });
});

describe("onLoopbackPermissionClick", () => {
  it("reports not granted when the request rejects, instead of leaving it unhandled", async () => {
    const api: LoopbackPermissionsApi = {
      request: vi.fn(() => Promise.reject(new Error("no user gesture"))),
    };
    const onResult = vi.fn();
    const handler = onLoopbackPermissionClick(api, "localhost", onResult);
    handler();
    await vi.waitFor(() => {
      expect(onResult).toHaveBeenCalledWith(false);
    });
  });

  it("requests only when the click handler runs, not before", async () => {
    const { api, request } = fakePermissions(true);
    const onResult = vi.fn();
    const handler = onLoopbackPermissionClick(api, "127.0.0.1", onResult);
    expect(request).not.toHaveBeenCalled();
    handler();
    expect(request).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      expect(onResult).toHaveBeenCalledWith(true);
    });
  });
});
