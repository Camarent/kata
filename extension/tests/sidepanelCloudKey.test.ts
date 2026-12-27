// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { ANTHROPIC_BASE_URL, OPENAI_BASE_URL } from "../src/config";
import { KIND_DEFAULTS } from "../src/cloudKey";
import {
  saveEngineMissing,
  saveLastEngine,
  type EngineMissing,
} from "../src/engineStatus";
import { cloudKeyHandlers } from "../src/sidepanelCloudKey";
import type { PanelState } from "../src/sidepanel";
import type { StorageArea } from "../src/tokenStore";
import { failureMessage } from "../src/ui/failureMessages";
import {
  renderCloudKeySettings,
  type CloudKeyDraft,
} from "../src/ui/panel/CloudKeyForm";
import { TEXT_CLOUD_KEY } from "../src/ui/strings";
import { userMessage } from "../src/ui/userMessage";
import type { AddonModelUsage } from "../src/coreClientUsage";

/** Storage fake: holds what is written, nothing leaves the test. */
function memoryArea(): StorageArea {
  const data: Record<string, unknown> = {};
  return {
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

/** Permission API fake that grants or refuses every request. */
function permissionsApi(granted: boolean) {
  const request = vi.fn((_request: { origins: string[] }) =>
    Promise.resolve(granted),
  );
  return { request };
}

/** Fetch fake that answers with the status it is given. */
function answeringStatus(status: number): typeof fetch {
  return (() =>
    Promise.resolve(new Response("{}", { status }))) as typeof fetch;
}

const RAW_KEY = "sk-ant-api03-SECRETKEY1234";
const MASKED_KEY = "sk-ant-...1234";
const ONE_USAGE: AddonModelUsage[] = [
  {
    model: "claude-x",
    input_tokens: 10,
    output_tokens: 5,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    calls: 1,
  },
];

/** A panel state with no cloud key view yet, as the boot script leaves it. */
function panelState(): PanelState {
  return { session: null, status: { kind: "idle" } };
}

/** A save draft for the anthropic kind with its default model and base URL, with overrides. */
function draftOf(
  apiKey: string,
  overrides: Partial<CloudKeyDraft> = {},
): CloudKeyDraft {
  return {
    apiKey,
    kind: "anthropic",
    model: KIND_DEFAULTS.anthropic.model,
    baseUrl: ANTHROPIC_BASE_URL,
    engineOrder: "auto",
    ...overrides,
  };
}

/** Handlers over fresh storage and state; draw counts redraws. */
function setup(granted: boolean, usage: AddonModelUsage[] = []) {
  const area = memoryArea();
  const state = panelState();
  const permissions = permissionsApi(granted);
  const draw = vi.fn();
  const handlers = cloudKeyHandlers({
    area,
    fetchFn: answeringStatus(200),
    permissions,
    state,
    draw,
    loadUsage: () => Promise.resolve(usage),
  });
  return { area, state, permissions, draw, handlers };
}

describe("cloudKeyHandlers save", () => {
  it("shows only the masked key after save, never the raw key", async () => {
    const { area, state, handlers } = setup(true);
    await handlers.onSave(draftOf(RAW_KEY));
    expect(state.cloudKey?.masked).toBe(MASKED_KEY);
    expect(JSON.stringify(state.cloudKey)).not.toContain("SECRETKEY");
    expect(await area.get("cloudKey")).toEqual({
      cloudKey: {
        apiKey: RAW_KEY,
        baseUrl: ANTHROPIC_BASE_URL,
        kind: "anthropic",
        model: "claude-haiku-5-5",
      },
    });
  });

  it("asks for access to the Anthropic origin before saving", async () => {
    const { permissions, handlers } = setup(true);
    await handlers.onSave(draftOf(RAW_KEY));
    expect(permissions.request).toHaveBeenCalledWith({
      origins: [`${ANTHROPIC_BASE_URL}/*`],
    });
  });

  it("does not save when access is refused", async () => {
    const { area, state, handlers } = setup(false);
    await handlers.onSave(draftOf(RAW_KEY));
    expect(state.cloudKey?.notice).toBe(TEXT_CLOUD_KEY.needsAccess);
    expect(await area.get("cloudKey")).toEqual({ cloudKey: undefined });
  });

  it("refuses an empty key without asking for access", async () => {
    const { permissions, state, handlers } = setup(true);
    await handlers.onSave(draftOf("   "));
    expect(permissions.request).not.toHaveBeenCalled();
    expect(state.cloudKey?.notice).toBe(TEXT_CLOUD_KEY.emptyKey);
  });
});

describe("cloudKeyHandlers clear and test", () => {
  it("clear removes the stored key", async () => {
    const { area, state, handlers } = setup(true);
    await handlers.onSave(draftOf(RAW_KEY));
    await handlers.onClear();
    expect(await area.get("cloudKey")).toEqual({ cloudKey: undefined });
    expect(state.cloudKey?.masked).toBeNull();
    expect(state.cloudKey?.notice).toBe(TEXT_CLOUD_KEY.cleared);
  });

  it("test with no stored key says so", async () => {
    const { state, handlers } = setup(true);
    await handlers.onTest();
    expect(state.cloudKey?.notice).toBe(TEXT_CLOUD_KEY.noKeyToTest);
  });

  it("test shows the auth text when Anthropic refuses the key", async () => {
    const area = memoryArea();
    const state = panelState();
    const handlers = cloudKeyHandlers({
      area,
      fetchFn: answeringStatus(401),
      permissions: permissionsApi(true),
      state,
      draw: () => {},
      loadUsage: () => Promise.resolve([]),
    });
    await handlers.onSave(draftOf(RAW_KEY));
    await handlers.onTest();
    expect(state.cloudKey?.notice).toBe(failureMessage("key_rejected").message);
  });

  it("test shows the no-credit text when Anthropic answers 402", async () => {
    const area = memoryArea();
    const state = panelState();
    const handlers = cloudKeyHandlers({
      area,
      fetchFn: answeringStatus(402),
      permissions: permissionsApi(true),
      state,
      draw: () => {},
      loadUsage: () => Promise.resolve([]),
    });
    await handlers.onSave(draftOf(RAW_KEY));
    await handlers.onTest();
    expect(state.cloudKey?.notice).toBe(failureMessage("no_credit").message);
  });

  it("test asks for the host permission of the shown address and sends no request when refused", async () => {
    const area = memoryArea();
    const state = panelState();
    const permissions = permissionsApi(true);
    const fetchFn = vi.fn(answeringStatus(200));
    const handlers = cloudKeyHandlers({
      area,
      fetchFn,
      permissions,
      state,
      draw: () => {},
      loadUsage: () => Promise.resolve([]),
    });
    await handlers.onSave(draftOf(RAW_KEY));
    fetchFn.mockClear();
    permissions.request.mockClear();
    permissions.request.mockResolvedValueOnce(false);
    await handlers.onTest();
    expect(permissions.request).toHaveBeenCalledWith({
      origins: [`${ANTHROPIC_BASE_URL}/*`],
    });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(state.cloudKey?.notice).toBe(failureMessage("permission_missing").message);
  });

  it("test runs the key test after the host permission is granted", async () => {
    const area = memoryArea();
    const state = panelState();
    const permissions = permissionsApi(true);
    const fetchFn = vi.fn(answeringStatus(200));
    const handlers = cloudKeyHandlers({
      area,
      fetchFn,
      permissions,
      state,
      draw: () => {},
      loadUsage: () => Promise.resolve([]),
    });
    await handlers.onSave(draftOf(RAW_KEY));
    fetchFn.mockClear();
    permissions.request.mockClear();
    await handlers.onTest();
    expect(permissions.request).toHaveBeenCalledWith({
      origins: [`${ANTHROPIC_BASE_URL}/*`],
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(state.cloudKey?.notice).not.toBe(failureMessage("permission_missing").message);
  });

  it("test with no stored key asks for no permission", async () => {
    const { permissions, state, handlers } = setup(true);
    await handlers.onTest();
    expect(permissions.request).not.toHaveBeenCalled();
    expect(state.cloudKey?.notice).toBe(TEXT_CLOUD_KEY.noKeyToTest);
  });

  it("test says no key when the view still shows one that storage no longer holds", async () => {
    const { area, permissions, state, handlers } = setup(true);
    await handlers.onSave(draftOf(RAW_KEY));
    await area.remove("cloudKey");
    permissions.request.mockClear();
    await handlers.onTest();
    expect(permissions.request).toHaveBeenCalledWith({
      origins: [`${ANTHROPIC_BASE_URL}/*`],
    });
    expect(state.cloudKey?.notice).toBe(TEXT_CLOUD_KEY.noKeyToTest);
  });

  it("test shows the network text when the test request cannot reach Anthropic", async () => {
    const area = memoryArea();
    const state = panelState();
    const handlers = cloudKeyHandlers({
      area,
      fetchFn: (() =>
        Promise.reject(new TypeError("Failed to fetch"))) as typeof fetch,
      permissions: permissionsApi(true),
      state,
      draw: () => {},
      loadUsage: () => Promise.resolve([]),
    });
    await handlers.onSave(draftOf(RAW_KEY));
    await handlers.onTest();
    expect(state.cloudKey?.notice).toBe(failureMessage("network").message);
  });
});

describe("cloudKeyHandlers page render", () => {
  it("renders no raw key and an empty key input after save", async () => {
    const { state, handlers } = setup(true);
    const typing = renderCloudKeySettings(undefined, handlers);
    const input = typing.querySelector<HTMLInputElement>(
      "input.cloud-key-input",
    );
    if (input === null) throw new Error("cloud key input missing");
    input.value = RAW_KEY;
    await handlers.onSave(draftOf(input.value));
    // The panel redraw builds the page again from the view, as renderPanel does.
    const page = renderCloudKeySettings(state.cloudKey ?? undefined, handlers);
    expect(page.innerHTML).not.toContain(RAW_KEY);
    expect(page.textContent).toContain(MASKED_KEY);
    expect(
      page.querySelector<HTMLInputElement>("input.cloud-key-input")?.value,
    ).toBe("");
  });
});

describe("cloudKeyHandlers clear failure", () => {
  it("shows the error and keeps the masked key when storage removal fails", async () => {
    const area = memoryArea();
    const failure = new Error("storage offline");
    const failingArea: StorageArea = {
      ...area,
      remove: () => Promise.reject(failure),
    };
    const state = panelState();
    const handlers = cloudKeyHandlers({
      area: failingArea,
      fetchFn: answeringStatus(200),
      permissions: permissionsApi(true),
      state,
      draw: () => {},
      loadUsage: () => Promise.resolve([]),
    });
    await handlers.onSave(draftOf(RAW_KEY));
    await handlers.onClear();
    expect(state.cloudKey?.notice).toBe(userMessage(failure));
    expect(state.cloudKey?.masked).toBe(MASKED_KEY);
  });
});

describe("cloudKeyHandlers open", () => {
  it("loads today's add-on usage rows into the view", async () => {
    const { state, handlers } = setup(true, ONE_USAGE);
    await handlers.onOpen();
    expect(state.settingsPage).toBe("cloudKey");
    expect(state.cloudKey?.usage).toEqual(ONE_USAGE);
  });
});

/** Each reason no engine ran, with the text the status line shows for it. */
const MISSING_CASES: ReadonlyArray<readonly [EngineMissing, string]> = [
  ["local", TEXT_CLOUD_KEY.engineMissingLocal],
  ["cloud", TEXT_CLOUD_KEY.engineMissingCloud],
  ["both", TEXT_CLOUD_KEY.engineMissingBoth],
  ["permission", TEXT_CLOUD_KEY.engineMissingPermission],
  ["local_permission", TEXT_CLOUD_KEY.engineMissingLocalPermission],
  ["images", TEXT_CLOUD_KEY.engineMissingImages],
];

describe("cloudKeyHandlers engine status line", () => {
  it("shows no call yet when nothing is recorded", async () => {
    const { state, handlers } = setup(true);
    await handlers.onOpen();
    expect(state.cloudKey?.engineStatus).toBe(TEXT_CLOUD_KEY.engineStatusNone);
  });

  it("shows the local model when it was the last engine that answered", async () => {
    const { area, state, handlers } = setup(true);
    await saveLastEngine(area, { engine: "local", at: 1 });
    await handlers.onOpen();
    expect(state.cloudKey?.engineStatus).toBe(
      `${TEXT_CLOUD_KEY.engineStatusLast} ${TEXT_CLOUD_KEY.engineStatusLocal}`,
    );
  });

  it("shows the cloud when it was the last engine that answered", async () => {
    const { area, state, handlers } = setup(true);
    await saveLastEngine(area, { engine: "cloud", at: 2 });
    await handlers.onOpen();
    expect(state.cloudKey?.engineStatus).toBe(
      `${TEXT_CLOUD_KEY.engineStatusLast} ${TEXT_CLOUD_KEY.engineStatusCloud}`,
    );
  });

  it.each(MISSING_CASES)("shows the missing note for %s", async (missing, text) => {
    const { area, state, handlers } = setup(true);
    await saveEngineMissing(area, missing);
    await handlers.onOpen();
    expect(state.cloudKey?.engineStatus).toBe(text);
  });

  it("shows the missing note over an earlier engine that answered", async () => {
    const { area, state, handlers } = setup(true);
    await saveLastEngine(area, { engine: "local", at: 3 });
    await saveEngineMissing(area, "cloud");
    await handlers.onOpen();
    expect(state.cloudKey?.engineStatus).toBe(TEXT_CLOUD_KEY.engineMissingCloud);
  });

  it("keeps the status line after save", async () => {
    const { area, state, handlers } = setup(true);
    await saveLastEngine(area, { engine: "local", at: 4 });
    await handlers.onSave(draftOf(RAW_KEY));
    expect(state.cloudKey?.engineStatus).toBe(
      `${TEXT_CLOUD_KEY.engineStatusLast} ${TEXT_CLOUD_KEY.engineStatusLocal}`,
    );
  });
});

describe("cloudKeyHandlers save failure", () => {
  it("shows the network entry when the save cannot reach the server", async () => {
    const area = memoryArea();
    const offlineArea: StorageArea = {
      ...area,
      set: () => Promise.reject(new TypeError("Failed to fetch")),
    };
    const state = panelState();
    const handlers = cloudKeyHandlers({
      area: offlineArea,
      fetchFn: answeringStatus(200),
      permissions: permissionsApi(true),
      state,
      draw: () => {},
      loadUsage: () => Promise.resolve([]),
    });
    await handlers.onSave(draftOf(RAW_KEY));
    expect(state.cloudKey?.notice).toBe(failureMessage("network").message);
  });
});

describe("cloudKeyHandlers provider settings", () => {
  it("saves the openai kind with its model and base URL and reads them back on open", async () => {
    const { area, state, permissions, handlers } = setup(true);
    await handlers.onSave(
      draftOf(RAW_KEY, {
        kind: "openai",
        model: "gpt-4o-mini",
        baseUrl: OPENAI_BASE_URL,
        engineOrder: "cloud",
      }),
    );
    expect(await area.get("cloudKey")).toEqual({
      cloudKey: {
        apiKey: RAW_KEY,
        baseUrl: OPENAI_BASE_URL,
        kind: "openai",
        model: "gpt-4o-mini",
      },
    });
    expect(permissions.request).toHaveBeenCalledWith({
      origins: ["https://api.openai.com/*"],
    });
    await handlers.onOpen();
    expect(state.cloudKey?.settings).toEqual({
      kind: "openai",
      model: "gpt-4o-mini",
      baseUrl: OPENAI_BASE_URL,
      engineOrder: "cloud",
    });
  });

  it("saves a loopback base URL without asking the browser for access", async () => {
    const { area, permissions, handlers } = setup(false);
    await handlers.onSave(
      draftOf(RAW_KEY, {
        kind: "openai",
        model: "local-model",
        baseUrl: "http://127.0.0.1:8080/v1",
      }),
    );
    expect(permissions.request).not.toHaveBeenCalled();
    expect(await area.get("cloudKey")).toEqual({
      cloudKey: {
        apiKey: RAW_KEY,
        baseUrl: "http://127.0.0.1:8080/v1",
        kind: "openai",
        model: "local-model",
      },
    });
  });

  it("saves the anthropic kind with its model and reads it back on open", async () => {
    const { area, state, handlers } = setup(true);
    await handlers.onSave(draftOf(RAW_KEY, { model: "claude-test-model" }));
    expect(await area.get("cloudKey")).toEqual({
      cloudKey: {
        apiKey: RAW_KEY,
        baseUrl: ANTHROPIC_BASE_URL,
        kind: "anthropic",
        model: "claude-test-model",
      },
    });
    await handlers.onOpen();
    expect(state.cloudKey?.settings).toEqual({
      kind: "anthropic",
      model: "claude-test-model",
      baseUrl: ANTHROPIC_BASE_URL,
      engineOrder: "auto",
    });
  });

  it("saves the base URL trimmed of surrounding spaces and newlines", async () => {
    const { area, permissions, handlers } = setup(true);
    await handlers.onSave(
      draftOf(RAW_KEY, {
        kind: "openai",
        model: "gpt-4o-mini",
        baseUrl: ` ${OPENAI_BASE_URL}\n`,
      }),
    );
    expect(permissions.request).toHaveBeenCalledWith({
      origins: ["https://api.openai.com/*"],
    });
    expect(await area.get("cloudKey")).toEqual({
      cloudKey: {
        apiKey: RAW_KEY,
        baseUrl: OPENAI_BASE_URL,
        kind: "openai",
        model: "gpt-4o-mini",
      },
    });
  });

  it("saves a loopback openai server with an empty key", async () => {
    const { area, state, handlers } = setup(false);
    await handlers.onSave(
      draftOf("", {
        kind: "openai",
        model: "local-model",
        baseUrl: "http://127.0.0.1:8080/v1",
      }),
    );
    expect(state.cloudKey?.notice).toBe(TEXT_CLOUD_KEY.saved);
    expect(await area.get("cloudKey")).toEqual({
      cloudKey: {
        apiKey: "",
        baseUrl: "http://127.0.0.1:8080/v1",
        kind: "openai",
        model: "local-model",
      },
    });
  });

  it("saves the engine order and reads it back on open", async () => {
    const { area, state, handlers } = setup(true);
    await handlers.onSave(draftOf(RAW_KEY, { engineOrder: "local" }));
    expect(await area.get("engineOrder")).toEqual({ engineOrder: "local" });
    await handlers.onOpen();
    expect(state.cloudKey?.settings.engineOrder).toBe("local");
  });

  it("refuses an empty model without asking for access", async () => {
    const { permissions, state, handlers } = setup(true);
    await handlers.onSave(draftOf(RAW_KEY, { model: "  " }));
    expect(permissions.request).not.toHaveBeenCalled();
    expect(state.cloudKey?.notice).toBe(TEXT_CLOUD_KEY.emptyModel);
  });

  it("clear removes the key and keeps the engine order", async () => {
    const { area, state, handlers } = setup(true);
    await handlers.onSave(draftOf(RAW_KEY, { engineOrder: "cloud" }));
    await handlers.onClear();
    expect(await area.get("cloudKey")).toEqual({ cloudKey: undefined });
    expect(await area.get("engineOrder")).toEqual({ engineOrder: "cloud" });
    expect(state.cloudKey?.settings.engineOrder).toBe("cloud");
  });
});
