import { describe, expect, it, vi } from "vitest";
import { REQUEST_TIMEOUT_MS } from "../src/config";
import {
  DEFAULT_LOCAL_MODEL_SETTINGS,
  isLoopbackHost,
  loadLocalModelSettings,
  probeModel,
  saveLocalModelSettings,
  type LocalModelSettings,
} from "../src/localModel";
import type { StorageArea } from "../src/tokenStore";

/** In-memory storage area for the tests; holds whatever is written. */
function memoryArea(
  initial: Record<string, unknown> = {},
): StorageArea & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = { ...initial };
  return {
    data,
    get: (key) => Promise.resolve({ [key]: data[key] }),
    set: (items) => {
      Object.assign(data, items);
      return Promise.resolve();
    },
    remove: (key) => {
      delete data[key];
      return Promise.resolve();
    },
  };
}

/** Fake fetch that records the requested URL and answers with the given body. */
function fakeFetch(
  body: unknown,
  status = 200,
): { fetchFn: typeof fetch; urls: string[] } {
  const urls: string[] = [];
  const fetchFn = ((input: string | URL | Request) => {
    urls.push(String(input));
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  }) as typeof fetch;
  return { fetchFn, urls };
}

describe("isLoopbackHost", () => {
  it("accepts 127.0.0.1, localhost, ::1 and [::1]", () => {
    for (const host of ["127.0.0.1", "localhost", "::1", "[::1]"]) {
      expect(isLoopbackHost(host)).toBe(true);
    }
  });

  it("rejects decoy, LAN and wildcard hosts", () => {
    for (const host of [
      "127.0.0.1.evil.com",
      "localhost.evil.test",
      "[::1",
      "::1]",
      "evil-localhost",
      "0.0.0.0",
      "192.168.1.10",
      "example.com",
      "userinfo@127.0.0.1",
      "user@localhost",
      "",
    ]) {
      expect(isLoopbackHost(host)).toBe(false);
    }
  });
});

describe("loadLocalModelSettings", () => {
  it("returns the defaults 127.0.0.1:11434 when nothing is stored", async () => {
    const settings = await loadLocalModelSettings(memoryArea());
    expect(settings).toEqual({ host: "127.0.0.1", port: 11434, modelName: "" });
    expect(settings).toEqual(DEFAULT_LOCAL_MODEL_SETTINGS);
  });

  it("returns the defaults when the stored host is not loopback", async () => {
    const area = memoryArea({
      "kata.localModel": { host: "192.168.1.10", port: 9000, modelName: "m" },
    });
    expect(await loadLocalModelSettings(area)).toEqual(
      DEFAULT_LOCAL_MODEL_SETTINGS,
    );
  });

  it("returns the defaults for a malformed stored value", async () => {
    const area = memoryArea({ "kata.localModel": "not settings" });
    expect(await loadLocalModelSettings(area)).toEqual(
      DEFAULT_LOCAL_MODEL_SETTINGS,
    );
  });
});

describe("saveLocalModelSettings", () => {
  it("round-trips valid settings through storage", async () => {
    const area = memoryArea();
    const settings: LocalModelSettings = {
      host: "localhost",
      port: 8080,
      modelName: "llama",
    };
    await saveLocalModelSettings(area, settings);
    expect(await loadLocalModelSettings(area)).toEqual(settings);
  });

  it("refuses a non-loopback host and stores nothing", async () => {
    const area = memoryArea();
    await expect(
      saveLocalModelSettings(area, {
        host: "localhost.evil.test",
        port: 11434,
        modelName: "",
      }),
    ).rejects.toThrow(/loopback/);
    expect(area.data).toEqual({});
  });

  it("refuses a port outside 1 to 65535", async () => {
    const area = memoryArea();
    for (const port of [0, 65536, 1.5]) {
      await expect(
        saveLocalModelSettings(area, {
          host: "127.0.0.1",
          port,
          modelName: "",
        }),
      ).rejects.toThrow(/port/);
    }
    expect(area.data).toEqual({});
  });
});

describe("probeModel", () => {
  it("reads the first model id from GET /v1/models on the loopback host", async () => {
    const { fetchFn, urls } = fakeFetch({
      data: [{ id: "llama3" }, { id: "other" }],
    });
    const result = await probeModel(
      { host: "127.0.0.1", port: 11434, modelName: "" },
      fetchFn,
    );
    expect(result).toEqual({ ok: true, model: "llama3" });
    expect(urls).toEqual(["http://127.0.0.1:11434/v1/models"]);
  });

  it("brackets an IPv6 host in the request URL", async () => {
    const { fetchFn, urls } = fakeFetch({ data: [{ id: "m" }] });
    await probeModel({ host: "::1", port: 8080, modelName: "" }, fetchFn);
    expect(urls).toEqual(["http://[::1]:8080/v1/models"]);
  });

  it("brackets an IPv6 host given with brackets exactly once", async () => {
    const { fetchFn, urls } = fakeFetch({ data: [{ id: "m" }] });
    await probeModel({ host: "[::1]", port: 8080, modelName: "" }, fetchFn);
    expect(urls).toEqual(["http://[::1]:8080/v1/models"]);
  });

  it("refuses the unbalanced host [::1 without sending a request", async () => {
    const { fetchFn, urls } = fakeFetch({ data: [{ id: "m" }] });
    const result = await probeModel(
      { host: "[::1", port: 8080, modelName: "" },
      fetchFn,
    );
    expect(result).toEqual({
      ok: false,
      errorText: "local model host is not a loopback host",
    });
    expect(urls).toEqual([]);
  });

  it("refuses a non-loopback host without sending a request", async () => {
    const { fetchFn, urls } = fakeFetch({ data: [{ id: "m" }] });
    const result = await probeModel(
      { host: "192.168.1.10", port: 11434, modelName: "" },
      fetchFn,
    );
    expect(result).toEqual({
      ok: false,
      errorText: "local model host is not a loopback host",
    });
    expect(urls).toEqual([]);
  });

  it("returns a fixed errorText when the server is offline, with no host in it", async () => {
    const fetchFn = (() =>
      Promise.reject(new TypeError("fetch failed"))) as typeof fetch;
    const result = await probeModel(
      { host: "127.0.0.1", port: 11434, modelName: "" },
      fetchFn,
    );
    expect(result).toEqual({
      ok: false,
      errorText: "local model server is offline",
    });
  });

  it("sends the probe with redirect set to error, so a redirect is not followed", async () => {
    const inits: (RequestInit | undefined)[] = [];
    const fetchFn = ((_input: string | URL | Request, init?: RequestInit) => {
      inits.push(init);
      // fetch with redirect "error" rejects instead of following the 302 to the Location host.
      return Promise.reject(new TypeError("fetch failed"));
    }) as typeof fetch;
    const result = await probeModel(
      { host: "127.0.0.1", port: 11434, modelName: "" },
      fetchFn,
    );
    expect(inits).toEqual([
      { method: "GET", redirect: "error", signal: expect.any(AbortSignal) },
    ]);
    expect(result).toEqual({
      ok: false,
      errorText: "local model server is offline",
    });
  });

  it("returns the timeout errorText when the body stalls past REQUEST_TIMEOUT_MS", async () => {
    const controller = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(controller.signal);
    try {
      const stalledBody = new ReadableStream({
        pull(streamController) {
          controller.abort();
          streamController.error(
            new DOMException("The operation was aborted.", "AbortError"),
          );
        },
      });
      const fetchFn = (() =>
        Promise.resolve(
          new Response(stalledBody, { status: 200 }),
        )) as typeof fetch;
      const result = await probeModel(
        { host: "127.0.0.1", port: 11434, modelName: "" },
        fetchFn,
      );
      expect(timeout).toHaveBeenCalledWith(REQUEST_TIMEOUT_MS);
      expect(result).toEqual({
        ok: false,
        errorText: "local model server did not answer in time",
      });
    } finally {
      timeout.mockRestore();
    }
  });

  it("aborts the probe after REQUEST_TIMEOUT_MS and returns a fixed errorText", async () => {
    const controller = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(controller.signal);
    try {
      const fetchFn = (() => {
        controller.abort();
        return Promise.reject(
          new DOMException("The operation was aborted.", "AbortError"),
        );
      }) as typeof fetch;
      const result = await probeModel(
        { host: "127.0.0.1", port: 11434, modelName: "" },
        fetchFn,
      );
      expect(timeout).toHaveBeenCalledWith(REQUEST_TIMEOUT_MS);
      expect(result).toEqual({
        ok: false,
        errorText: "local model server did not answer in time",
      });
    } finally {
      timeout.mockRestore();
    }
  });

  it("returns a fixed errorText for an HTTP error status", async () => {
    const { fetchFn } = fakeFetch({}, 500);
    const result = await probeModel(
      { host: "127.0.0.1", port: 11434, modelName: "" },
      fetchFn,
    );
    expect(result).toEqual({
      ok: false,
      errorText: "local model server returned an error",
    });
  });

  it("reports no model loaded when the list is empty", async () => {
    const { fetchFn } = fakeFetch({ data: [] });
    const result = await probeModel(
      { host: "127.0.0.1", port: 11434, modelName: "" },
      fetchFn,
    );
    expect(result).toEqual({
      ok: false,
      errorText: "local model server has no model loaded",
    });
  });
});
