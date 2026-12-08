import { describe, expect, it, vi } from "vitest";
import { DEFAULT_LOCAL_MODEL_SETTINGS, probeModel, type LocalModelSettings } from "../src/localModel";
import { renderPanel, type PanelHandlers, type PanelState } from "../src/sidepanel";
import type { StorageArea } from "../src/tokenStore";
import { failureMessage } from "../src/ui/failureMessages";
import {
  UNENCRYPTED_HOST_WARNING,
  jobFailureText,
  localModelHandlers,
  localModelStatusText,
  needsUnencryptedWarning,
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
  it("shows the fixed other copy when the write fails, never the raw error text", async () => {
    const state = panelState();
    const area: StorageArea = { ...memoryArea(), set: () => Promise.reject(new Error("quota exceeded for user 42")) };
    const handlers = localModelHandlers({ area, fetchFn: offlineFetch, permissions: permissionsApi(true), state, draw: () => {} });
    await handlers.onSave({ scheme: "http", host: "localhost", port: 8080, modelName: "phi", useLocalModel: false });
    expect(state.localModel?.notice).toBe(failureMessage("unknown").message);
  });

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

/** Panel handlers that do nothing: the save test only needs the settings tab drawn. */
function stubPanelHandlers(): PanelHandlers {
  return {
    onTab: vi.fn(),
    onSignIn: vi.fn(),
    onDisconnect: vi.fn(),
    onChangeServer: vi.fn(),
    onCancelChange: vi.fn(),
    onKnown: vi.fn(async () => "saved" as const),
    onScan: vi.fn(async () => {}),
    onReview: vi.fn(async () => {}),
    onSetConcept: vi.fn(async () => {}),
    onCloseReview: vi.fn(),
    onOpenCourse: vi.fn(async () => {}),
    onDeleteCourse: vi.fn(async () => {}),
    onCreateCourse: vi.fn(async () => {}),
    onRegenerateCourse: vi.fn(async () => {}),
    onModelhost: vi.fn(async () => ({ ok: true, text: "done" })),
    localModel: { onSave: vi.fn(async () => {}), onCheck: vi.fn(async () => {}), onAllow: vi.fn() },
  };
}

describe("localModelHandlers save through the panel draw", () => {
  it("clears the saved flag after its draw and keeps a host typed after the save", async () => {
    const root = document.createElement("main");
    document.body.append(root);
    try {
      const state: PanelState = {
        session: { baseUrl: "http://localhost:8000", token: "t" },
        rows: [],
        status: { kind: "idle" },
        tab: "settings",
        localModel: { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS }, probe: null },
      };
      const handlers = localModelHandlers({
        area: memoryArea(),
        fetchFn: offlineFetch,
        permissions: permissionsApi(true),
        state,
        draw: () => renderPanel(root, state, stubPanelHandlers()),
      });
      renderPanel(root, state, stubPanelHandlers());

      await handlers.onSave({ ...DEFAULT_LOCAL_MODEL_SETTINGS, host: "localhost", port: 8080 });
      expect(state.localModel?.saved).toBe(false);
      // onSave's own draw shows the stored value before anything is typed.
      expect(root.querySelector<HTMLInputElement>("input[aria-label='Host']")?.value).toBe("localhost");

      renderPanel(root, state, stubPanelHandlers());
      expect(root.querySelector<HTMLInputElement>("input[aria-label='Host']")?.value).toBe("localhost");

      const host = root.querySelector<HTMLInputElement>("input[aria-label='Host']");
      if (host === null) throw new Error("host input missing");
      host.value = "10.0.0.5";
      renderPanel(root, state, stubPanelHandlers());

      expect(root.querySelector<HTMLInputElement>("input[aria-label='Host']")?.value).toBe("10.0.0.5");
    } finally {
      root.remove();
    }
  });
});

describe("localModelHandlers permission", () => {
  it("asks the browser for the loopback origin of the stored host and reports the grant", () => {
    const state = panelState();
    const permissions = permissionsApi(true);
    const handlers = localModelHandlers({ area: memoryArea(), fetchFn: offlineFetch, permissions, state, draw: () => {} });
    handlers.onAllow("127.0.0.1");
    expect(permissions.request).toHaveBeenCalledWith({ origins: ["http://127.0.0.1/*"] });
  });

  it("asks for the typed host, not the stored one, and says it was granted", async () => {
    const state = panelState();
    const permissions = permissionsApi(true);
    const handlers = localModelHandlers({ area: memoryArea(), fetchFn: offlineFetch, permissions, state, draw: () => {} });
    handlers.onAllow("nas.lan");
    await vi.waitFor(() => expect(state.localModel?.notice).toBe("Access granted."));
    expect(permissions.request).toHaveBeenCalledWith({ origins: ["http://nas.lan/*"] });
  });

  it("says access not granted when the browser refuses the host", async () => {
    const state = panelState();
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: offlineFetch,
      permissions: permissionsApi(false),
      state,
      draw: () => {},
    });
    handlers.onAllow("nas.lan");
    await vi.waitFor(() => expect(state.localModel?.notice).toBe("Access not granted."));
  });
});

describe("localModelHandlers check", () => {
  it("puts the server's refusal reason in the notice", async () => {
    const state = panelState();
    const refused = (() => Promise.reject(new TypeError("refused"))) as typeof fetch;
    const handlers = localModelHandlers({ area: memoryArea(), fetchFn: refused, permissions: permissionsApi(true), state, draw: () => {} });
    await handlers.onCheck();
    expect(state.localModel?.notice).toBe("local model server is offline");
  });

  it("puts the host-refused reason in the notice when the connection is refused", async () => {
    const state = panelState();
    const refusedConnection = (() => Promise.reject(new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }))) as typeof fetch;
    const handlers = localModelHandlers({ area: memoryArea(), fetchFn: refusedConnection, permissions: permissionsApi(true), state, draw: () => {} });
    await handlers.onCheck();
    expect(state.localModel?.notice).toBe("local model server refused the connection");
  });

  it("puts the missing-model reason in the notice", async () => {
    const state = panelState();
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: answering({ data: [{ id: "llama3" }] }),
      permissions: permissionsApi(true),
      state,
      draw: () => {},
    });
    state.localModel = { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS, modelName: "phi" }, probe: null };
    await handlers.onCheck();
    expect(state.localModel?.notice).toBe("local model was not found on the server");
  });

  it("clears the notice when the check passes", async () => {
    const state = panelState();
    state.localModel = { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS }, probe: null, notice: "old" };
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: answering({ data: [{ id: "llama3" }] }),
      permissions: permissionsApi(true),
      state,
      draw: () => {},
    });
    await handlers.onCheck();
    expect(state.localModel?.notice).toBeUndefined();
  });
});

describe("localModelHandlers save with the local model switch", () => {
  it("saves the local model off and shows the reason when turning on has no model name", async () => {
    const state = panelState();
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: offlineFetch,
      permissions: permissionsApi(true),
      state,
      draw: () => {},
    });
    await handlers.onSave({ ...DEFAULT_LOCAL_MODEL_SETTINGS, useLocalModel: true });
    expect(state.localModel?.notice).toBe("Pick a model name before you turn on the local model.");
    expect(state.localModel?.settings.useLocalModel).toBe(false);
  });

  it("keeps the local model on when the probe of the form passes", async () => {
    const state = panelState();
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: answering({ data: [{ id: "phi" }] }),
      permissions: permissionsApi(true),
      state,
      draw: () => {},
    });
    await handlers.onSave({ ...DEFAULT_LOCAL_MODEL_SETTINGS, modelName: "phi", useLocalModel: true });
    expect(state.localModel?.settings.useLocalModel).toBe(true);
    expect(state.localModel?.notice).toBe("Saved.");
  });

  it("saves the local model off with the probe error when the probe of the form fails", async () => {
    const state = panelState();
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: offlineFetch,
      permissions: permissionsApi(true),
      state,
      draw: () => {},
    });
    await handlers.onSave({ ...DEFAULT_LOCAL_MODEL_SETTINGS, modelName: "phi", useLocalModel: true });
    expect(state.localModel?.settings.useLocalModel).toBe(false);
    expect(state.localModel?.notice).toBe("local model server is offline");
  });

  it("saves with the tick off and makes no probe", async () => {
    const state = panelState();
    const fetchSpy = vi.fn(offlineFetch);
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: fetchSpy as typeof fetch,
      permissions: permissionsApi(true),
      state,
      draw: () => {},
    });
    await handlers.onSave({ ...DEFAULT_LOCAL_MODEL_SETTINGS, modelName: "phi", useLocalModel: false });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(state.localModel?.settings.useLocalModel).toBe(false);
    expect(state.localModel?.notice).toBe("Saved.");
  });

  it("probes the host typed in the form, not the stored host", async () => {
    const state = panelState();
    const urls: string[] = [];
    const recording = ((input: RequestInfo | URL) => {
      urls.push(String(input));
      return Promise.resolve(new Response(JSON.stringify({ data: [{ id: "phi" }] }), { status: 200 }));
    }) as typeof fetch;
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: recording,
      permissions: permissionsApi(true),
      state,
      draw: () => {},
    });
    state.localModel = { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS, host: "127.0.0.1" }, probe: null };
    await handlers.onSave({ ...DEFAULT_LOCAL_MODEL_SETTINGS, host: "localhost", modelName: "phi", useLocalModel: true });
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("localhost");
    expect(urls[0]).not.toContain("127.0.0.1");
    expect(state.localModel?.settings.useLocalModel).toBe(true);
  });

  it("saves the local model off with the model-name reason when a stored-on model name is blanked", async () => {
    const state = panelState();
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: answering({ data: [{ id: "phi" }] }),
      permissions: permissionsApi(true),
      state,
      draw: () => {},
    });
    state.localModel = { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS, modelName: "phi", useLocalModel: true }, probe: null };
    await handlers.onSave({ ...DEFAULT_LOCAL_MODEL_SETTINGS, modelName: "", useLocalModel: true });
    expect(state.localModel?.notice).toBe("Pick a model name before you turn on the local model.");
    expect(state.localModel?.settings.useLocalModel).toBe(false);
  });
});

describe("renderLocalModelSettings local model switch and warning", () => {
  const handlersStub = () => ({ onSave: vi.fn(() => Promise.resolve()), onCheck: vi.fn(() => Promise.resolve()), onAllow: vi.fn() });

  it("shows the use checkbox off by default", () => {
    const view = { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS }, probe: null };
    const section = renderLocalModelSettings(view, handlersStub());
    expect(section.querySelector<HTMLInputElement>(".local-model-use-input")?.checked).toBe(false);
  });

  it("saves the checkbox value with the form", () => {
    const view = { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS, modelName: "phi" }, probe: null };
    const handlers = handlersStub();
    const section = renderLocalModelSettings(view, handlers);
    const use = section.querySelector<HTMLInputElement>(".local-model-use-input");
    if (use === null) throw new Error("use checkbox is missing");
    use.checked = true;
    section.querySelector<HTMLFormElement>(".local-model-form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(handlers.onSave).toHaveBeenCalledWith(expect.objectContaining({ useLocalModel: true }));
  });

  it("needsUnencryptedWarning is true for http to a non-loopback host", () => {
    expect(needsUnencryptedWarning({ ...DEFAULT_LOCAL_MODEL_SETTINGS, scheme: "http", host: "nas.lan" })).toBe(true);
  });

  it("needsUnencryptedWarning is false for http to a loopback host", () => {
    expect(needsUnencryptedWarning({ ...DEFAULT_LOCAL_MODEL_SETTINGS, scheme: "http", host: "127.0.0.1" })).toBe(false);
  });

  it("needsUnencryptedWarning is false for https to a non-loopback host", () => {
    expect(needsUnencryptedWarning({ ...DEFAULT_LOCAL_MODEL_SETTINGS, scheme: "https", host: "nas.lan" })).toBe(false);
  });

  it("shows the unencrypted warning for a plain http host off this machine", () => {
    const view = { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS, host: "nas.lan" }, probe: null };
    const section = renderLocalModelSettings(view, handlersStub());
    expect(section.querySelector(".local-model-warning")?.textContent).toBe(UNENCRYPTED_HOST_WARNING);
  });

  it("hides the warning for a loopback host", () => {
    const view = { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS }, probe: null };
    const section = renderLocalModelSettings(view, handlersStub());
    expect(section.querySelector(".local-model-warning")).toBeNull();
  });

  it("hides the warning for an https host off this machine", () => {
    const view = { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS, scheme: "https" as const, host: "nas.lan" }, probe: null };
    const section = renderLocalModelSettings(view, handlersStub());
    expect(section.querySelector(".local-model-warning")).toBeNull();
  });

  it("shows the warning when a typed remote host replaces a stored loopback http host", async () => {
    const view = { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS }, probe: null };
    const section = renderLocalModelSettings(view, handlersStub());
    const hostInput = section.querySelector<HTMLInputElement>(".local-model-host-input");
    if (hostInput === null) throw new Error("host input is missing");
    expect(section.querySelector(".local-model-warning")).toBeNull();
    hostInput.value = "nas.lan";
    hostInput.dispatchEvent(new Event("input"));
    await vi.waitFor(() =>
      expect(section.querySelector(".local-model-warning")?.textContent).toBe(UNENCRYPTED_HOST_WARNING),
    );
  });

  it("hides the warning again when the typed host is loopback", async () => {
    const view = { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS, host: "nas.lan" }, probe: null };
    const section = renderLocalModelSettings(view, handlersStub());
    const hostInput = section.querySelector<HTMLInputElement>(".local-model-host-input");
    if (hostInput === null) throw new Error("host input is missing");
    hostInput.value = "127.0.0.1";
    hostInput.dispatchEvent(new Event("input"));
    await vi.waitFor(() => expect(section.querySelector(".local-model-warning")).toBeNull());
  });

  it("names the allow button for the host and passes the typed host", () => {
    const view = { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS }, probe: null };
    const handlers = handlersStub();
    const section = renderLocalModelSettings(view, handlers);
    const allow = section.querySelector<HTMLButtonElement>(".local-model-allow");
    expect(allow?.textContent).toBe("Allow access to this host");
    const hostInput = section.querySelector<HTMLInputElement>(".local-model-host-input");
    if (hostInput === null) throw new Error("host input is missing");
    hostInput.value = " nas.lan ";
    allow?.click();
    expect(handlers.onAllow).toHaveBeenCalledWith("nas.lan");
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

  it("marks a failed check with the error class and leaves an ok check plain", () => {
    const handlers = { onSave: vi.fn(() => Promise.resolve()), onCheck: vi.fn(() => Promise.resolve()), onAllow: vi.fn() };
    const settings = { scheme: "http" as const, host: "127.0.0.1", port: 11434, modelName: "llama3", useLocalModel: false };
    const failed = renderLocalModelSettings(
      { settings, probe: { ok: false as const, errorText: "local model server is offline" } },
      handlers,
    );
    expect(failed.querySelector(".local-model-status")?.classList.contains("err")).toBe(true);
    const ok = renderLocalModelSettings({ settings, probe: { ok: true as const, model: "llama3" } }, handlers);
    expect(ok.querySelector(".local-model-status")?.classList.contains("err")).toBe(false);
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

  it("calls onAllow when the Allow access to this host button is clicked", () => {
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
