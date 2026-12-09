import { describe, expect, it, vi } from "vitest";
import { ANTHROPIC_BASE_URL } from "../src/config";
import { cloudKeyHandlers } from "../src/sidepanelCloudKey";
import type { PanelState } from "../src/sidepanel";
import type { StorageArea } from "../src/tokenStore";
import { failureMessage } from "../src/ui/failureMessages";
import { renderCloudKeySettings } from "../src/ui/panel/CloudKeyForm";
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
  return { session: null, rows: [], status: { kind: "idle" } };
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
    await handlers.onSave(RAW_KEY);
    expect(state.cloudKey?.masked).toBe(MASKED_KEY);
    expect(JSON.stringify(state.cloudKey)).not.toContain("SECRETKEY");
    expect(await area.get("cloudKey")).toEqual({
      cloudKey: {
        apiKey: RAW_KEY,
        baseUrl: ANTHROPIC_BASE_URL,
        kind: "anthropic",
        model: "claude-haiku-4-5",
      },
    });
  });

  it("asks for access to the Anthropic origin before saving", async () => {
    const { permissions, handlers } = setup(true);
    await handlers.onSave(RAW_KEY);
    expect(permissions.request).toHaveBeenCalledWith({
      origins: [`${ANTHROPIC_BASE_URL}/*`],
    });
  });

  it("does not save when access is refused", async () => {
    const { area, state, handlers } = setup(false);
    await handlers.onSave(RAW_KEY);
    expect(state.cloudKey?.notice).toBe(TEXT_CLOUD_KEY.needsAccess);
    expect(await area.get("cloudKey")).toEqual({ cloudKey: undefined });
  });

  it("refuses an empty key without asking for access", async () => {
    const { permissions, state, handlers } = setup(true);
    await handlers.onSave("   ");
    expect(permissions.request).not.toHaveBeenCalled();
    expect(state.cloudKey?.notice).toBe(TEXT_CLOUD_KEY.emptyKey);
  });
});

describe("cloudKeyHandlers clear and test", () => {
  it("clear removes the stored key", async () => {
    const { area, state, handlers } = setup(true);
    await handlers.onSave(RAW_KEY);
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
    await handlers.onSave(RAW_KEY);
    await handlers.onTest();
    expect(state.cloudKey?.notice).toBe(failureMessage("bad_key").message);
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
    await handlers.onSave(RAW_KEY);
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
    await handlers.onSave(input.value);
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
    await handlers.onSave(RAW_KEY);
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
    await handlers.onSave(RAW_KEY);
    expect(state.cloudKey?.notice).toBe(failureMessage("network").message);
  });
});
