// @ts-nocheck
// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_LOCAL_MODEL_SETTINGS,
  PROBE_NOT_GRANTED_TEXT,
  probeModel,
  type LocalModelSettings,
} from "../src/localModel";
import { defaultModelTable } from "../src/modelLevels";
import {
  renderPanel,
  type PanelHandlers,
  type PanelState,
} from "../src/sidepanel";
import type { StorageArea } from "../src/tokenStore";
import { failureMessage } from "../src/ui/failureMessages";
import {
  UNENCRYPTED_HOST_WARNING,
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
    status: { kind: "idle" },
    localModel: { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS }, probe: null },
  };
}

/** Fetch fake that answers with one JSON body and the status it is given. */
function answering(body: unknown): typeof fetch {
  return (() =>
    Promise.resolve(
      new Response(JSON.stringify(body), { status: 200 }),
    )) as typeof fetch;
}

/** Fetch fake whose connection fails before any answer, as when nothing listens. */
const offlineFetch = (() =>
  Promise.reject(new TypeError("connection refused"))) as typeof fetch;

/** Permission API fake that grants or refuses every request and counts them. */
function permissionsApi(granted: boolean) {
  const request = vi.fn((_request: { origins: string[] }) =>
    Promise.resolve(granted),
  );
  const contains = vi.fn((_request: { origins: string[] }) =>
    Promise.resolve(granted),
  );
  return { request, contains };
}

describe("localModelStatusText", () => {
  it("says yes with the model name when the server answers", async () => {
    const probe = await probeModel(
      DEFAULT_LOCAL_MODEL_SETTINGS,
      answering({ data: [{ id: "llama3" }] }),
    );
    expect(localModelStatusText(probe)).toBe("Answers: yes (model llama3)");
  });

  it("says no with the fixed error text when nothing listens", async () => {
    const probe = await probeModel(DEFAULT_LOCAL_MODEL_SETTINGS, offlineFetch);
    expect(localModelStatusText(probe)).toBe(
      "Answers: no. local model server is offline",
    );
  });

  it("says not checked before any probe", () => {
    expect(localModelStatusText(null)).toBe("Not checked yet.");
  });
});

describe("localModelHandlers save", () => {
  it("shows the fixed other copy when the write fails, never the raw error text", async () => {
    const state = panelState();
    const area: StorageArea = {
      ...memoryArea(),
      set: () => Promise.reject(new Error("quota exceeded for user 42")),
    };
    const handlers = localModelHandlers({
      area,
      fetchFn: offlineFetch,
      permissions: permissionsApi(true),
      state,
      draw: () => {},
    });
    await handlers.onSave({
      scheme: "http",
      host: "localhost",
      port: 8080,
      models: defaultModelTable(),
    });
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
    await handlers.onSave({
      scheme: "http",
      host: "user@nas.lan",
      port: 11434,
      models: defaultModelTable(),
    });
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
    const wanted: LocalModelSettings = {
      scheme: "http",
      host: "localhost",
      port: 8080,
      models: defaultModelTable(),
    };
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
    onOpenCoursePreview: vi.fn(async () => {}),
    onDeleteCourse: vi.fn(async () => {}),
    onCreateCourse: vi.fn(async () => {}),
    onRegenerateCourse: vi.fn(async () => {}),
    onModelhost: vi.fn(async () => ({ ok: true, text: "done" })),
    localModel: {
      onSave: vi.fn(async () => {}),
      onCheck: vi.fn(async () => {}),
    },
  };
}

describe("localModelHandlers save through the panel draw", () => {
  const failingArea = (): StorageArea => ({
    ...memoryArea(),
    set: () => Promise.reject(new Error("quota exceeded")),
  });

  it.each([
    ["a model check", memoryArea, true, "check"],
    ["a save the browser refuses", memoryArea, false, "save"],
    ["a save that fails to write", failingArea, true, "save"],
  ] as const)("keeps a typed host across %s", async (_name, area, granted, action) => {
    const root = document.createElement("main");
    document.body.append(root);
    try {
      const state: PanelState = { ...panelState(), tab: "settings", settingsPage: "models", session: { baseUrl: "http://localhost:8000", token: "t" } };
      const handlers = localModelHandlers({
        area: area(),
        fetchFn: offlineFetch,
        permissions: permissionsApi(granted),
        state,
        draw: () => renderPanel(root, state, stubPanelHandlers()),
      });
      renderPanel(root, state, stubPanelHandlers());
      const host = root.querySelector<HTMLInputElement>("input[aria-label='Host']");
      if (host === null) throw new Error("host input missing");
      host.value = "10.0.0.5";

      if (action === "check") await handlers.onCheck();
      else await handlers.onSave({ ...DEFAULT_LOCAL_MODEL_SETTINGS, host: "10.0.0.5" });

      expect(root.querySelector<HTMLInputElement>("input[aria-label='Host']")?.value).toBe("10.0.0.5");
    } finally {
      root.remove();
    }
  });

  it("clears the saved flag after its draw and keeps a host typed after the save", async () => {
    const root = document.createElement("main");
    document.body.append(root);
    try {
      const state: PanelState = {
        session: { baseUrl: "http://localhost:8000", token: "t" },
        status: { kind: "idle" },
        tab: "settings",
        settingsPage: "models",
        localModel: {
          settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS },
          probe: null,
        },
      };
      const handlers = localModelHandlers({
        area: memoryArea(),
        fetchFn: offlineFetch,
        permissions: permissionsApi(true),
        state,
        draw: () => renderPanel(root, state, stubPanelHandlers()),
      });
      renderPanel(root, state, stubPanelHandlers());

      await handlers.onSave({
        ...DEFAULT_LOCAL_MODEL_SETTINGS,
        host: "localhost",
        port: 8080,
      });
      expect(state.localModel?.saved).toBe(false);
      // onSave's own draw shows the stored value before anything is typed.
      expect(
        root.querySelector<HTMLInputElement>("input[aria-label='Host']")?.value,
      ).toBe("localhost");

      renderPanel(root, state, stubPanelHandlers());
      expect(
        root.querySelector<HTMLInputElement>("input[aria-label='Host']")?.value,
      ).toBe("localhost");

      const host = root.querySelector<HTMLInputElement>(
        "input[aria-label='Host']",
      );
      if (host === null) throw new Error("host input missing");
      host.value = "10.0.0.5";
      renderPanel(root, state, stubPanelHandlers());

      expect(
        root.querySelector<HTMLInputElement>("input[aria-label='Host']")?.value,
      ).toBe("10.0.0.5");
    } finally {
      root.remove();
    }
  });
});

describe("localModelHandlers save permission", () => {
  it("requests the typed non-loopback host origin before any await in the click", () => {
    const state = panelState();
    const permissions = permissionsApi(true);
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: offlineFetch,
      permissions,
      state,
      draw: () => {},
    });
    void handlers.onSave({
      scheme: "http",
      host: "nas.lan",
      port: 11434,
      models: defaultModelTable(),
    });
    expect(permissions.request).toHaveBeenCalledTimes(1);
    expect(permissions.request).toHaveBeenCalledWith({
      origins: ["http://nas.lan/*"],
    });
  });

  it("asks the browser for nothing when the host is refused as invalid", async () => {
    const state = panelState();
    const permissions = permissionsApi(true);
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: offlineFetch,
      permissions,
      state,
      draw: () => {},
    });
    await handlers.onSave({
      scheme: "http",
      host: "user@nas.lan",
      port: 11434,
      models: defaultModelTable(),
    });
    expect(permissions.request).not.toHaveBeenCalled();
    expect(state.localModel?.notice).toBe(
      "local model host must not contain credentials",
    );
  });

  it("requests nothing for a loopback host and saves it", async () => {
    const state = panelState();
    const permissions = permissionsApi(true);
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: offlineFetch,
      permissions,
      state,
      draw: () => {},
    });
    await handlers.onSave({
      scheme: "http",
      host: "localhost",
      port: 8080,
      models: defaultModelTable(),
    });
    expect(permissions.request).not.toHaveBeenCalled();
    expect(state.localModel?.notice).toBe("Saved.");
  });

  it("saves nothing and flips no setting when the browser refuses the host", async () => {
    const state = panelState();
    const base = memoryArea();
    const set = vi.fn(base.set);
    const area: StorageArea = { ...base, set };
    const handlers = localModelHandlers({
      area,
      fetchFn: offlineFetch,
      permissions: permissionsApi(false),
      state,
      draw: () => {},
    });
    await handlers.onSave({
      scheme: "http",
      host: "nas.lan",
      port: 11434,
      models: defaultModelTable(),
    });
    expect(set).not.toHaveBeenCalled();
    expect(state.localModel?.settings).toEqual(DEFAULT_LOCAL_MODEL_SETTINGS);
    expect(state.localModel?.notice).toBe(
      failureMessage("permission_refused").message,
    );
  });

  it("treats a rejected request as refused and saves nothing", async () => {
    const state = panelState();
    const set = vi.fn(memoryArea().set);
    const area: StorageArea = { ...memoryArea(), set };
    const permissions = {
      request: vi.fn(() => Promise.reject(new Error("no user gesture"))),
    };
    const handlers = localModelHandlers({
      area,
      fetchFn: offlineFetch,
      permissions,
      state,
      draw: () => {},
    });
    await handlers.onSave({
      scheme: "http",
      host: "nas.lan",
      port: 11434,
      models: defaultModelTable(),
    });
    expect(set).not.toHaveBeenCalled();
    expect(state.localModel?.notice).toBe(
      failureMessage("permission_refused").message,
    );
  });
});

describe("localModelHandlers check", () => {
  it("says the host is not granted when a non-loopback host has no permission", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const state = panelState();
      state.localModel = {
        settings: { scheme: "https", host: "nas.lan", port: 8443 },
        probe: null,
      };
      const handlers = localModelHandlers({
        area: memoryArea(),
        fetchFn: offlineFetch,
        permissions: permissionsApi(false),
        state,
        draw: () => {},
      });
      await handlers.onCheck();
      expect(state.localModel?.probe).toEqual({
        ok: false,
        errorText: PROBE_NOT_GRANTED_TEXT,
      });
    } finally {
      consoleError.mockRestore();
    }
  });

  it("puts the server's refusal reason in the notice", async () => {
    const state = panelState();
    const refused = (() =>
      Promise.reject(new TypeError("refused"))) as typeof fetch;
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: refused,
      permissions: permissionsApi(true),
      state,
      draw: () => {},
    });
    await handlers.onCheck();
    expect(state.localModel?.notice).toBe(
      failureMessage("probe_failed").message,
    );
  });

  it("puts the host-refused reason in the notice when the connection is refused", async () => {
    const state = panelState();
    const refusedConnection = (() =>
      Promise.reject(
        new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }),
      )) as typeof fetch;
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: refusedConnection,
      permissions: permissionsApi(true),
      state,
      draw: () => {},
    });
    await handlers.onCheck();
    expect(state.localModel?.notice).toBe(
      failureMessage("probe_failed").message,
    );
  });

  it("reports the first listed model with no notice, whatever the stored level table names", async () => {
    const state = panelState();
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: answering({ data: [{ id: "llama3" }] }),
      permissions: permissionsApi(true),
      state,
      draw: () => {},
    });
    state.localModel = {
      settings: {
        ...DEFAULT_LOCAL_MODEL_SETTINGS,
        models: { ...defaultModelTable(), tag: "phi" },
      },
      probe: null,
    };
    await handlers.onCheck();
    expect(state.localModel?.probe).toEqual({ ok: true, model: "llama3" });
    expect(state.localModel?.notice).toBeUndefined();
  });

  it("clears the notice when the check passes", async () => {
    const state = panelState();
    state.localModel = {
      settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS },
      probe: null,
      notice: "old",
    };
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

describe("localModelHandlers save keeps the typed settings", () => {
  it("probes the saved host on save, with no model name to send", async () => {
    const state = panelState();
    const fetchSpy = vi.fn(offlineFetch);
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: fetchSpy as typeof fetch,
      permissions: permissionsApi(true),
      state,
      draw: () => {},
    });
    await handlers.onSave({
      ...DEFAULT_LOCAL_MODEL_SETTINGS,
      host: "localhost",
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(state.localModel?.settings.host).toBe("localhost");
    expect(state.localModel?.probe?.ok).toBe(false);
    expect(state.localModel?.notice).toBe("Saved.");
  });

  it("keeps the typed host and shows the probe pass", async () => {
    const state = panelState();
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: answering({ data: [{ id: "phi" }] }),
      permissions: permissionsApi(true),
      state,
      draw: () => {},
    });
    await handlers.onSave({ ...DEFAULT_LOCAL_MODEL_SETTINGS });
    expect(state.localModel?.probe).toEqual({ ok: true, model: "phi" });
    expect(state.localModel?.notice).toBe("Saved.");
  });

  it("keeps the typed host when the probe fails and shows only the probe result", async () => {
    const state = panelState();
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: offlineFetch,
      permissions: permissionsApi(true),
      state,
      draw: () => {},
    });
    await handlers.onSave({
      ...DEFAULT_LOCAL_MODEL_SETTINGS,
      host: "localhost",
    });
    expect(state.localModel?.settings.host).toBe("localhost");
    expect(state.localModel?.probe?.ok).toBe(false);
    expect(state.localModel?.notice).toBe("Saved.");
  });

  it("probes the host typed in the form, not the stored host", async () => {
    const state = panelState();
    const urls: string[] = [];
    const recording = ((input: RequestInfo | URL) => {
      urls.push(String(input));
      return Promise.resolve(
        new Response(JSON.stringify({ data: [{ id: "phi" }] }), {
          status: 200,
        }),
      );
    }) as typeof fetch;
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: recording,
      permissions: permissionsApi(true),
      state,
      draw: () => {},
    });
    state.localModel = {
      settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS, host: "127.0.0.1" },
      probe: null,
    };
    await handlers.onSave({
      ...DEFAULT_LOCAL_MODEL_SETTINGS,
      host: "localhost",
    });
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("localhost");
    expect(urls[0]).not.toContain("127.0.0.1");
    expect(state.localModel?.settings.host).toBe("localhost");
  });
});

describe("renderLocalModelSettings form without a switch", () => {
  const handlersStub = () => ({
    onSave: vi.fn(() => Promise.resolve()),
    onCheck: vi.fn(() => Promise.resolve()),
  });

  it("renders no use checkbox", () => {
    const view = { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS }, probe: null };
    const section = renderLocalModelSettings(view, handlersStub());
    expect(section.querySelector(".local-model-use-input")).toBeNull();
  });

  it("test_local_form_has_no_model_name_or_ollama", () => {
    const view = { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS }, probe: null };
    const section = renderLocalModelSettings(view, handlersStub());
    expect(
      section.querySelectorAll('input[aria-label^="Model level"]'),
    ).toHaveLength(0);
    expect(section.querySelectorAll(".local-model-level-input")).toHaveLength(
      0,
    );
    expect(section.querySelectorAll(".local-model-model-input")).toHaveLength(
      0,
    );
    expect(section.querySelectorAll("input")).toHaveLength(2);
    expect(section.textContent).not.toMatch(/ollama/i);
  });

  it("saves the form with the host and port typed and the stored model table unchanged", () => {
    const view = { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS }, probe: null };
    const handlers = handlersStub();
    const section = renderLocalModelSettings(view, handlers);
    section
      .querySelector<HTMLFormElement>(".local-model-form")
      ?.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(handlers.onSave).toHaveBeenCalledWith({
      scheme: "http",
      host: "127.0.0.1",
      port: 11434,
      models: defaultModelTable(),
    });
  });

  it("needsUnencryptedWarning is true for http to a non-loopback host", () => {
    expect(
      needsUnencryptedWarning({
        ...DEFAULT_LOCAL_MODEL_SETTINGS,
        scheme: "http",
        host: "nas.lan",
      }),
    ).toBe(true);
  });

  it("needsUnencryptedWarning is false for http to a loopback host", () => {
    expect(
      needsUnencryptedWarning({
        ...DEFAULT_LOCAL_MODEL_SETTINGS,
        scheme: "http",
        host: "127.0.0.1",
      }),
    ).toBe(false);
  });

  it("needsUnencryptedWarning is false for https to a non-loopback host", () => {
    expect(
      needsUnencryptedWarning({
        ...DEFAULT_LOCAL_MODEL_SETTINGS,
        scheme: "https",
        host: "nas.lan",
      }),
    ).toBe(false);
  });

  it("shows the unencrypted warning for a plain http host off this machine", () => {
    const view = {
      settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS, host: "nas.lan" },
      probe: null,
    };
    const section = renderLocalModelSettings(view, handlersStub());
    expect(section.querySelector(".local-model-warning")?.textContent).toBe(
      UNENCRYPTED_HOST_WARNING,
    );
  });

  it("hides the warning for a loopback host", () => {
    const view = { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS }, probe: null };
    const section = renderLocalModelSettings(view, handlersStub());
    expect(section.querySelector(".local-model-warning")).toBeNull();
  });

  it("hides the warning for an https host off this machine", () => {
    const view = {
      settings: {
        ...DEFAULT_LOCAL_MODEL_SETTINGS,
        scheme: "https" as const,
        host: "nas.lan",
      },
      probe: null,
    };
    const section = renderLocalModelSettings(view, handlersStub());
    expect(section.querySelector(".local-model-warning")).toBeNull();
  });

  it("shows the warning when a typed remote host replaces a stored loopback http host", async () => {
    const view = { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS }, probe: null };
    const section = renderLocalModelSettings(view, handlersStub());
    const hostInput = section.querySelector<HTMLInputElement>(
      ".local-model-host-input",
    );
    if (hostInput === null) throw new Error("host input is missing");
    expect(section.querySelector(".local-model-warning")).toBeNull();
    hostInput.value = "nas.lan";
    hostInput.dispatchEvent(new Event("input"));
    await vi.waitFor(() =>
      expect(section.querySelector(".local-model-warning")?.textContent).toBe(
        UNENCRYPTED_HOST_WARNING,
      ),
    );
  });

  it("hides the warning again when the typed host is loopback", async () => {
    const view = {
      settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS, host: "nas.lan" },
      probe: null,
    };
    const section = renderLocalModelSettings(view, handlersStub());
    const hostInput = section.querySelector<HTMLInputElement>(
      ".local-model-host-input",
    );
    if (hostInput === null) throw new Error("host input is missing");
    hostInput.value = "127.0.0.1";
    hostInput.dispatchEvent(new Event("input"));
    await vi.waitFor(() =>
      expect(section.querySelector(".local-model-warning")).toBeNull(),
    );
  });

  it("has no Allow access button: Save is the only control that asks for the host", () => {
    const view = { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS }, probe: null };
    const section = renderLocalModelSettings(view, handlersStub());
    expect(section.querySelector(".local-model-allow")).toBeNull();
    expect(section.querySelector(".local-model-save")?.textContent).toBe(
      "Save settings",
    );
  });
});

describe("renderLocalModelSettings", () => {
  it("shows the address, port and the answer line", () => {
    const view = {
      settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS },
      probe: { ok: true as const, model: "llama3" },
    };
    const handlers = {
      onSave: vi.fn(() => Promise.resolve()),
      onCheck: vi.fn(() => Promise.resolve()),
    };
    const section = renderLocalModelSettings(view, handlers);
    expect(section.querySelector(".local-model-address")?.textContent).toBe(
      "Address: http://127.0.0.1:11434",
    );
    expect(section.querySelector(".local-model-port")?.textContent).toBe(
      "Port: 11434",
    );
    expect(section.querySelector(".local-model-model-input")).toBeNull();
    expect(section.querySelector(".local-model-status")?.textContent).toBe(
      "Answers: yes (model llama3)",
    );
  });

  it("marks a failed check with the error class and leaves an ok check plain", () => {
    const handlers = {
      onSave: vi.fn(() => Promise.resolve()),
      onCheck: vi.fn(() => Promise.resolve()),
    };
    const settings = { ...DEFAULT_LOCAL_MODEL_SETTINGS };
    const failed = renderLocalModelSettings(
      {
        settings,
        probe: {
          ok: false as const,
          errorText: "local model server is offline",
        },
      },
      handlers,
    );
    expect(
      failed.querySelector(".local-model-status")?.classList.contains("err"),
    ).toBe(true);
    const ok = renderLocalModelSettings(
      { settings, probe: { ok: true as const, model: "llama3" } },
      handlers,
    );
    expect(
      ok.querySelector(".local-model-status")?.classList.contains("err"),
    ).toBe(false);
  });

  it("shows the fallback line when the chosen model is not on the server", () => {
    const view = {
      settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS },
      probe: null,
      fallback: { chosen: "kata-l", used: "llama3" },
    };
    const handlers = {
      onSave: vi.fn(() => Promise.resolve()),
      onCheck: vi.fn(() => Promise.resolve()),
    };
    const section = renderLocalModelSettings(view, handlers);
    expect(section.querySelector(".local-model-fallback")?.textContent).toBe(
      "Model kata-l is not on the server; llama3 is used instead.",
    );
  });

  it("shows no fallback line when no fallback is stored", () => {
    const handlers = {
      onSave: vi.fn(() => Promise.resolve()),
      onCheck: vi.fn(() => Promise.resolve()),
    };
    const section = renderLocalModelSettings(
      {
        settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS },
        probe: null,
        fallback: null,
      },
      handlers,
    );
    expect(section.querySelector(".local-model-fallback")).toBeNull();
  });

  it("submits the form with the host trimmed and the stored model table", async () => {
    const view = {
      settings: {
        scheme: "http" as const,
        host: "127.0.0.1",
        port: 11434,
        models: defaultModelTable(),
      },
      probe: null,
    };
    const handlers = {
      onSave: vi.fn(() => Promise.resolve()),
      onCheck: vi.fn(() => Promise.resolve()),
    };
    const section = renderLocalModelSettings(view, handlers);
    const hostInput = section.querySelector<HTMLInputElement>(
      ".local-model-host-input",
    );
    const portInput = section.querySelector<HTMLInputElement>(
      ".local-model-port-input",
    );
    const form = section.querySelector<HTMLFormElement>(".local-model-form");
    if (hostInput === null || portInput === null || form === null) {
      throw new Error("settings form is missing a field");
    }
    hostInput.value = " localhost ";
    portInput.value = "8080";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(handlers.onSave).toHaveBeenCalledWith({
      scheme: "http",
      host: "localhost",
      port: 8080,
      models: defaultModelTable(),
    });
  });
});
