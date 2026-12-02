import { describe, expect, it, vi } from "vitest";
import {
  LOOPBACK_ORIGIN_PATTERNS,
  loopbackOriginPattern,
  onLoopbackPermissionClick,
  requestLoopbackPermission,
  type LoopbackPermissionsApi,
} from "../src/localModelPermission";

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
