import { describe, expect, it, vi } from "vitest";
import { DEFAULT_LOCAL_MODEL_SETTINGS, probeModel, type LocalModelSettings } from "../src/localModel";
import type { PanelState } from "../src/sidepanel";
import type { StorageArea } from "../src/tokenStore";
import {
  jobFailureText,
  localModelHandlers,
  localModelStatusText,
  renderLocalModelSettings,
} from "../src/sidepanelLocalModel";

/** In-memory storage area: holds whatever is written, nothing leaves the test. */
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

/** A panel state with the default local model view, as the boot script sets it. */
function panelState(): PanelState {
  return {
    session: null,
    rows: [],
    status: { kind: "idle" },
    localModel: { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS }, probe: null },
  };
}

/** Fetch fake that answers with one JSON body and the status it is given. */
function answering(body: unknown): typeof fetch {
  return (() => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }))) as typeof fetch;
}

/** Fetch fake whose connection fails before any answer, as when nothing listens. */
const offlineFetch = (() => Promise.reject(new TypeError("connection refused"))) as typeof fetch;

/** Permission API fake that grants or refuses every request and counts them. */
function permissionsApi(granted: boolean) {
  const request = vi.fn((_request: { origins: string[] }) => Promise.resolve(granted));
  return { request };
}

describe("localModelStatusText", () => {
  it("says yes with the model name when the server answers", async () => {
    const probe = await probeModel(DEFAULT_LOCAL_MODEL_SETTINGS, answering({ data: [{ id: "llama3" }] }));
    expect(localModelStatusText(probe)).toBe("Answers: yes (model llama3)");
  });

  it("says no with the fixed error text when nothing listens", async () => {
    const probe = await probeModel(DEFAULT_LOCAL_MODEL_SETTINGS, offlineFetch);
    expect(localModelStatusText(probe)).toBe("Answers: no. local model server is offline");
  });

  it("says not checked before any probe", () => {
    expect(localModelStatusText(null)).toBe("Not checked yet.");
  });
});

describe("localModelHandlers save", () => {
  it("refuses a host with credentials, shows the message and keeps the stored settings", async () => {
    const state = panelState();
    const draw = vi.fn();
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: offlineFetch,
      permissions: permissionsApi(true),
      state,
      draw,
    });
    await handlers.onSave({ scheme: "http", host: "user@nas.lan", port: 11434, modelName: "", useLocalModel: false });
    expect(state.localModel?.notice).toBe(
      "local model host must not contain credentials",
    );
    expect(state.localModel?.settings.host).toBe("127.0.0.1");
    expect(draw).toHaveBeenCalled();
  });

  it("saves a loopback host and port and shows the saved notice", async () => {
    const state = panelState();
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: offlineFetch,
      permissions: permissionsApi(true),
      state,
      draw: () => {},
    });
    const wanted: LocalModelSettings = { scheme: "http", host: "localhost", port: 8080, modelName: "phi", useLocalModel: false };
    await handlers.onSave(wanted);
    expect(state.localModel?.settings).toEqual(wanted);
    expect(state.localModel?.notice).toBe("Saved.");
  });
});

describe("localModelHandlers permission", () => {
  it("asks the browser for the loopback origin of the stored host and reports the grant", () => {
    const state = panelState();
    const permissions = permissionsApi(true);
    const handlers = localModelHandlers({ area: memoryArea(), fetchFn: offlineFetch, permissions, state, draw: () => {} });
    handlers.onAllow();
    expect(permissions.request).toHaveBeenCalledWith({ origins: ["http://127.0.0.1/*"] });
  });
});

describe("renderLocalModelSettings", () => {
  it("shows the address, port, model name and the answer line", () => {
    const view = {
      settings: { scheme: "http" as const, host: "127.0.0.1", port: 11434, modelName: "llama3", useLocalModel: false },
      probe: { ok: true as const, model: "llama3" },
    };
    const handlers = { onSave: vi.fn(() => Promise.resolve()), onCheck: vi.fn(() => Promise.resolve()), onAllow: vi.fn() };
    const section = renderLocalModelSettings(view, handlers);
    expect(section.querySelector(".local-model-address")?.textContent).toBe("Address: http://127.0.0.1:11434");
    expect(section.querySelector(".local-model-port")?.textContent).toBe("Port: 11434");
    expect(section.querySelector(".local-model-name")?.textContent).toBe("Model: llama3");
    expect(section.querySelector(".local-model-status")?.textContent).toBe("Answers: yes (model llama3)");
  });

  it("submits the form with the host and model name trimmed", async () => {
    const view = {
      settings: { scheme: "http" as const, host: "127.0.0.1", port: 11434, modelName: "", useLocalModel: false },
      probe: null,
    };
    const handlers = { onSave: vi.fn(() => Promise.resolve()), onCheck: vi.fn(() => Promise.resolve()), onAllow: vi.fn() };
    const section = renderLocalModelSettings(view, handlers);
    const hostInput = section.querySelector<HTMLInputElement>(".local-model-host-input");
    const portInput = section.querySelector<HTMLInputElement>(".local-model-port-input");
    const modelInput = section.querySelector<HTMLInputElement>(".local-model-model-input");
    const form = section.querySelector<HTMLFormElement>(".local-model-form");
    if (hostInput === null || portInput === null || modelInput === null || form === null) {
      throw new Error("settings form is missing a field");
    }
    hostInput.value = " localhost ";
    portInput.value = "8080";
    modelInput.value = " phi ";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(handlers.onSave).toHaveBeenCalledWith({ scheme: "http", host: "localhost", port: 8080, modelName: "phi", useLocalModel: false });
  });

  it("calls onAllow when the Allow local access button is clicked", () => {
    const view = {
      settings: { scheme: "http" as const, host: "127.0.0.1", port: 11434, modelName: "", useLocalModel: false },
      probe: null,
    };
    const handlers = { onSave: vi.fn(() => Promise.resolve()), onCheck: vi.fn(() => Promise.resolve()), onAllow: vi.fn() };
    const section = renderLocalModelSettings(view, handlers);
    section.querySelector<HTMLButtonElement>(".local-model-allow")?.click();
    expect(handlers.onAllow).toHaveBeenCalledTimes(1);
  });
});

describe("jobFailureText", () => {
  it("maps relay_offline to the PC worker offline text", () => {
    expect(jobFailureText("relay_offline")).toBe("The PC worker is offline. Start it and try again.");
  });

  it("maps every core failure code to its own text", () => {
    const texts = ["relay_offline", "relay_timeout", "model_error", "provider_unavailable"].map(jobFailureText);
    expect(new Set(texts).size).toBe(4);
  });

  it("gives the unknown-reason text for a missing or unlisted code", () => {
    const unknown = "The job failed and gave no reason.";
    expect(jobFailureText(null)).toBe(unknown);
    expect(jobFailureText("constructor")).toBe(unknown);
  });
});
