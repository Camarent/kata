// @ts-nocheck
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REQUEST_TIMEOUT_MS } from "../src/config";
import {
  DEFAULT_LOCAL_MODEL_SETTINGS,
  PROBE_NOT_GRANTED_TEXT,
  isLoopbackHost,
  loadLocalModelSettings,
  localModelUrl,
  matchModelId,
  parseHostInput,
  probeModel,
  saveLocalModelSettings,
  type LocalModelSettings,
} from "../src/localModel";
import { needsUnencryptedWarning } from "../src/loopbackHost";
import { CLOUD_ONLY_LEVEL, DEFAULT_MODEL_LEVEL, defaultModelTable } from "../src/modelLevels";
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
    expect(settings).toEqual({
      scheme: "http",
      host: "127.0.0.1",
      port: 11434,
      models: defaultModelTable(),
    });
    expect(settings).toEqual(DEFAULT_LOCAL_MODEL_SETTINGS);
  });

  it("keeps a non-loopback host and fills scheme when neither is stored", async () => {
    const area = memoryArea({
      "kata.localModel": { host: "192.168.1.10", port: 9000 },
    });
    expect(await loadLocalModelSettings(area)).toEqual({
      scheme: "http",
      host: "192.168.1.10",
      port: 9000,
      models: defaultModelTable(),
    });
  });

  it("keeps a stored https scheme", async () => {
    const area = memoryArea({
      "kata.localModel": {
        scheme: "https",
        host: "nas.lan",
        port: 443,
      },
    });
    expect(await loadLocalModelSettings(area)).toEqual({
      scheme: "https",
      host: "nas.lan",
      port: 443,
      models: defaultModelTable(),
    });
  });

  it("drops a stored useLocalModel on load and rewrites the value once, host and port kept", async () => {
    const area = memoryArea({
      "kata.localModel": { scheme: "http", host: "nas.lan", port: 9000, useLocalModel: true },
    });
    const first = await loadLocalModelSettings(area);
    expect(first).toEqual({ scheme: "http", host: "nas.lan", port: 9000, models: defaultModelTable() });
    expect(area.data["kata.localModel"]).toEqual({ scheme: "http", host: "nas.lan", port: 9000 });
  });

  it("drops a stored modelName on load, rewrites the value once and keeps the stored models table", async () => {
    const models = { ...defaultModelTable(), tag: "kata-xl" };
    const area = memoryArea({
      "kata.localModel": { scheme: "http", host: "nas.lan", port: 9000, modelName: "m", models },
    });
    const first = await loadLocalModelSettings(area);
    expect(first).toEqual({ scheme: "http", host: "nas.lan", port: 9000, models });
    expect(area.data["kata.localModel"]).toEqual({ scheme: "http", host: "nas.lan", port: 9000, models });
    const setSpy = vi.spyOn(area, "set");
    await loadLocalModelSettings(area);
    expect(setSpy).not.toHaveBeenCalled();
  });

  it("drops a stored useLocalModel with an invalid host, keeping the stored host as it is", async () => {
    const area = memoryArea({
      "kata.localModel": { scheme: "http", host: "user@nas.lan", port: 9000, useLocalModel: true },
    });
    const first = await loadLocalModelSettings(area);
    expect(first).toEqual({ scheme: "http", host: "127.0.0.1", port: 11434, models: defaultModelTable() });
    expect(area.data["kata.localModel"]).toEqual({ scheme: "http", host: "user@nas.lan", port: 9000 });
  });

  it("returns the settings when the drop-on-load write is refused", async () => {
    const area = memoryArea({
      "kata.localModel": { scheme: "http", host: "nas.lan", port: 9000, useLocalModel: true },
    });
    vi.spyOn(area, "set").mockRejectedValueOnce(new Error("quota exceeded"));
    expect(await loadLocalModelSettings(area)).toEqual({ scheme: "http", host: "nas.lan", port: 9000, models: defaultModelTable() });
  });

  it("does not rewrite the stored value on a second load", async () => {
    const area = memoryArea({
      "kata.localModel": { scheme: "http", host: "nas.lan", port: 9000, useLocalModel: false },
    });
    await loadLocalModelSettings(area);
    const stored = area.data["kata.localModel"];
    const setSpy = vi.spyOn(area, "set");
    expect(await loadLocalModelSettings(area)).toEqual({ scheme: "http", host: "nas.lan", port: 9000, models: defaultModelTable() });
    expect(setSpy).not.toHaveBeenCalled();
    expect(area.data["kata.localModel"]).toBe(stored);
  });

  it("falls back to http when the stored scheme is not http or https", async () => {
    const area = memoryArea({
      "kata.localModel": { scheme: "ftp", host: "nas.lan", port: 21 },
    });
    expect((await loadLocalModelSettings(area)).scheme).toBe("http");
  });

  it("returns the defaults when the stored host carries credentials", async () => {
    const area = memoryArea({
      "kata.localModel": { host: "user@nas.lan", port: 9000 },
    });
    expect(await loadLocalModelSettings(area)).toEqual(
      DEFAULT_LOCAL_MODEL_SETTINGS,
    );
  });

  it("fills a bad stored class level from the default and keeps the good ones", async () => {
    const area = memoryArea({
      "kata.localModel": {
        scheme: "http",
        host: "127.0.0.1",
        port: 11434,
        models: { tag: 5, vision: "" },
      },
    });
    const loaded = await loadLocalModelSettings(area);
    expect(loaded.models.tag).toBe(DEFAULT_MODEL_LEVEL);
    expect(loaded.models.vision).toBe(CLOUD_ONLY_LEVEL);
    expect(loaded.models).toEqual(defaultModelTable());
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
      scheme: "http",
      host: "localhost",
      port: 8080,
      models: defaultModelTable(),
    };
    await saveLocalModelSettings(area, settings);
    expect(await loadLocalModelSettings(area)).toEqual(settings);
  });

  it("stores a remote host with a scheme", async () => {
    const area = memoryArea();
    const settings: LocalModelSettings = {
      scheme: "https",
      host: "nas.lan",
      port: 8443,
      models: defaultModelTable(),
    };
    await saveLocalModelSettings(area, settings);
    expect(await loadLocalModelSettings(area)).toEqual(settings);
  });

  it("stores the per-class model table and keeps a level the user set", async () => {
    const area = memoryArea();
    const models = { ...defaultModelTable(), tag: "kata-xl" };
    await saveLocalModelSettings(area, { ...DEFAULT_LOCAL_MODEL_SETTINGS, models });
    expect((await loadLocalModelSettings(area)).models).toEqual(models);
  });

  it("refuses an empty host and stores nothing", async () => {
    const area = memoryArea();
    await expect(
      saveLocalModelSettings(area, {
        scheme: "http",
        host: "",
        port: 11434,
        models: defaultModelTable(),
      }),
    ).rejects.toThrow(/must not be empty/);
    expect(area.data).toEqual({});
  });

  it("refuses credentials, a path and an unknown scheme, and stores nothing", async () => {
    const area = memoryArea();
    const bad: LocalModelSettings[] = [
      { scheme: "http", host: "user@nas.lan", port: 11434, models: defaultModelTable() },
      { scheme: "http", host: "nas.lan/v1", port: 11434, models: defaultModelTable() },
      // @ts-expect-error a scheme outside the union must be refused at runtime
      { scheme: "ftp", host: "nas.lan", port: 11434, models: defaultModelTable() },
      { scheme: "http", host: "[::1", port: 11434, models: defaultModelTable() },
    ];
    for (const settings of bad) {
      await expect(saveLocalModelSettings(area, settings)).rejects.toThrow();
    }
    expect(area.data).toEqual({});
  });

  it("refuses a wildcard host and stores nothing", async () => {
    const area = memoryArea();
    await expect(
      saveLocalModelSettings(area, {
        scheme: "http",
        host: "*",
        port: 11434,
      }),
    ).rejects.toThrow(/wildcard/);
    expect(area.data).toEqual({});
  });

  it("refuses a port outside 1 to 65535", async () => {
    const area = memoryArea();
    for (const port of [0, 65536, 1.5]) {
      await expect(
        saveLocalModelSettings(area, {
          scheme: "http",
          host: "127.0.0.1",
          port,
        }),
      ).rejects.toThrow(/port/);
    }
    expect(area.data).toEqual({});
  });
});

describe("probeModel when the request fails", () => {
  const remote: LocalModelSettings = { scheme: "https", host: "nas.lan", port: 8443 };
  const loopback: LocalModelSettings = { scheme: "http", host: "127.0.0.1", port: 11434 };
  const connectionFailed = (() =>
    Promise.reject(new TypeError("fetch failed"))) as typeof fetch;

  /** Permission fake answering contains with the given grant. */
  function containsAnswer(granted: boolean) {
    return { contains: vi.fn((_request: { origins: string[] }) => Promise.resolve(granted)) };
  }

  let consoleError: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    consoleError.mockRestore();
  });

  it("says the host is not granted, and logs the real error, when a remote host has no permission", async () => {
    const result = await probeModel(remote, connectionFailed, containsAnswer(false));
    expect(result).toEqual({ ok: false, errorText: PROBE_NOT_GRANTED_TEXT });
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalledWith(expect.any(String), expect.any(TypeError));
  });

  it("stays offline for a remote host the browser has granted", async () => {
    const result = await probeModel(remote, connectionFailed, containsAnswer(true));
    expect(result).toEqual({ ok: false, errorText: "local model server is offline" });
  });

  it("stays offline with no permissions argument", async () => {
    const result = await probeModel(remote, connectionFailed);
    expect(result).toEqual({ ok: false, errorText: "local model server is offline" });
    expect(consoleError).toHaveBeenCalledTimes(1);
  });

  it("stays offline when the permission check rejects", async () => {
    const broken = { contains: () => Promise.reject(new Error("no permissions api")) };
    const result = await probeModel(remote, connectionFailed, broken);
    expect(result).toEqual({ ok: false, errorText: "local model server is offline" });
  });

  it("stays offline for loopback, which the manifest always grants", async () => {
    const result = await probeModel(loopback, connectionFailed, containsAnswer(false));
    expect(result).toEqual({ ok: false, errorText: "local model server is offline" });
  });
});

describe("probeModel", () => {
  it("reads the first model id from GET /v1/models on the loopback host", async () => {
    const { fetchFn, urls } = fakeFetch({
      data: [{ id: "llama3" }, { id: "other" }],
    });
    const result = await probeModel(
      { scheme: "http", host: "127.0.0.1", port: 11434 },
      fetchFn,
    );
    expect(result).toEqual({ ok: true, model: "llama3" });
    expect(urls).toEqual(["http://127.0.0.1:11434/v1/models"]);
  });

  it("brackets an IPv6 host in the request URL", async () => {
    const { fetchFn, urls } = fakeFetch({ data: [{ id: "m" }] });
    await probeModel(
      { scheme: "http", host: "::1", port: 8080 },
      fetchFn,
    );
    expect(urls).toEqual(["http://[::1]:8080/v1/models"]);
  });

  it("brackets an IPv6 host given with brackets exactly once", async () => {
    const { fetchFn, urls } = fakeFetch({ data: [{ id: "m" }] });
    await probeModel(
      { scheme: "http", host: "[::1]", port: 8080 },
      fetchFn,
    );
    expect(urls).toEqual(["http://[::1]:8080/v1/models"]);
  });

  it("refuses the unbalanced host [::1 without sending a request", async () => {
    const { fetchFn, urls } = fakeFetch({ data: [{ id: "m" }] });
    const result = await probeModel(
      { scheme: "http", host: "[::1", port: 8080 },
      fetchFn,
    );
    expect(result).toEqual({
      ok: false,
      errorText: "local model settings are invalid",
    });
    expect(urls).toEqual([]);
  });

  it("probes a remote host over the stored scheme", async () => {
    const { fetchFn, urls } = fakeFetch({ data: [{ id: "m" }] });
    const result = await probeModel(
      { scheme: "https", host: "nas.lan", port: 8443 },
      fetchFn,
    );
    expect(result).toEqual({ ok: true, model: "m" });
    expect(urls).toEqual(["https://nas.lan:8443/v1/models"]);
  });

  it("reports a host that cannot be found, with no host in the text", async () => {
    const fetchFn = (() =>
      Promise.reject(
        new TypeError("fetch failed", {
          cause: Object.assign(new Error("getaddrinfo ENOTFOUND nas.lan"), {
            code: "ENOTFOUND",
          }),
        }),
      )) as typeof fetch;
    const result = await probeModel(
      { scheme: "http", host: "nas.lan", port: 11434 },
      fetchFn,
    );
    expect(result).toEqual({
      ok: false,
      errorText: "local model host could not be found",
    });
  });

  it("reports a refused connection with its own errorText", async () => {
    const fetchFn = (() =>
      Promise.reject(
        new TypeError("fetch failed", {
          cause: Object.assign(new Error("connect ECONNREFUSED"), {
            code: "ECONNREFUSED",
          }),
        }),
      )) as typeof fetch;
    const result = await probeModel(
      { scheme: "http", host: "127.0.0.1", port: 11434 },
      fetchFn,
    );
    expect(result).toEqual({
      ok: false,
      errorText: "local model server refused the connection",
    });
  });

  it("reports the first listed model even when the server lists several", async () => {
    const { fetchFn } = fakeFetch({ data: [{ id: "llama3" }, { id: "mistral" }] });
    const result = await probeModel(
      { scheme: "http", host: "127.0.0.1", port: 11434 },
      fetchFn,
    );
    expect(result).toEqual({ ok: true, model: "llama3" });
  });

  it("builds the URL with the stored scheme", () => {
    expect(
      localModelUrl(
        { scheme: "https", host: "nas.lan", port: 443 },
        "/v1/models",
      ),
    ).toBe("https://nas.lan:443/v1/models");
  });

  it("parses a typed scheme prefix into scheme and host", () => {
    expect(parseHostInput("https://nas.lan")).toEqual({ scheme: "https", host: "nas.lan" });
    expect(parseHostInput(" HTTP://10.0.0.5 ")).toEqual({ scheme: "http", host: "10.0.0.5" });
    expect(parseHostInput("nas.lan")).toEqual({ scheme: null, host: "nas.lan" });
  });

  it("refuses a typed scheme other than http or https", () => {
    expect(() => parseHostInput("ftp://nas.lan")).toThrow(/http or https/);
  });

  it("warns only for plain http to a non-loopback host", () => {
    expect(needsUnencryptedWarning("http", "192.168.1.10")).toBe(true);
    expect(needsUnencryptedWarning("http", "127.0.0.1")).toBe(false);
    expect(needsUnencryptedWarning("https", "nas.lan")).toBe(false);
  });

  it("returns a fixed errorText when the server is offline, with no host in it", async () => {
    const fetchFn = (() =>
      Promise.reject(new TypeError("fetch failed"))) as typeof fetch;
    const result = await probeModel(
      { scheme: "http", host: "127.0.0.1", port: 11434 },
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
      { scheme: "http", host: "127.0.0.1", port: 11434 },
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
        { scheme: "http", host: "127.0.0.1", port: 11434 },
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
        { scheme: "http", host: "127.0.0.1", port: 11434 },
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
      { scheme: "http", host: "127.0.0.1", port: 11434 },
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
      { scheme: "http", host: "127.0.0.1", port: 11434 },
      fetchFn,
    );
    expect(result).toEqual({
      ok: false,
      errorText: "local model server has no model loaded",
    });
  });
});

describe("matchModelId", () => {
  it("accepts a typed name without :latest and matches the id with :latest added", () => {
    expect(matchModelId(["kata-l:latest"], "kata-l")).toBe("kata-l:latest");
  });

  it("accepts a typed name with :latest and matches the bare id", () => {
    expect(matchModelId(["kata-l"], "kata-l:latest")).toBe("kata-l");
  });

  it("rejects a typed name that only shares a prefix with an id", () => {
    expect(matchModelId(["kata-lx"], "kata-l")).toBeNull();
  });
});
