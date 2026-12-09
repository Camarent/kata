import { describe, expect, it, vi } from "vitest";
import { DEFAULT_LOCAL_MODEL_SETTINGS } from "../src/localModel";
import { renderLocalModel, localModelHandlers } from "../src/sidepanelLocalModel";
import type { PanelState } from "../src/sidepanelState";
import type { StorageArea } from "../src/tokenStore";
import type { PanelHandlers } from "../src/types";
import { failureMessage } from "../src/ui/failureMessages";

/** Handlers the local model section never calls; only onModelhost differs per test. */
function panelHandlers(onModelhost: PanelHandlers["onModelhost"]): PanelHandlers {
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
    onModelhost,
  };
}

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

/** Permission API fake that refuses every request. */
function refusingPermissions() {
  return { request: vi.fn((_request: { origins: string[] }) => Promise.resolve(false)) };
}

/** Fetch fake whose connection fails before any answer, as when nothing listens. */
const offlineFetch = (() => Promise.reject(new TypeError("connection refused"))) as typeof fetch;

describe("failed modelhost job", () => {
  it("shows the failure message for its code and a Details disclosure with the provider outcomes", async () => {
    const section = renderLocalModel(
      panelHandlers(vi.fn(async () => ({ failed: true as const, reason: "relay_offline", detail: [{ provider: "ollama", outcome: "timeout" }] }))),
    );
    section.querySelector<HTMLButtonElement>(".modelhost-start")?.click();
    const text = section.querySelector("p.modelhost-text");
    await vi.waitFor(() => expect(text?.textContent).toBe(failureMessage("relay_offline").message));
    expect(section.querySelector("details.modelhost-details summary")?.textContent).toBe("Details");
    expect(section.querySelector("details.modelhost-details pre")?.textContent).toBe("code: relay_offline\nollama: timeout");
  });

  it("leaves an outcome outside the failure vocabulary out of the Details text", async () => {
    const section = renderLocalModel(
      panelHandlers(vi.fn(async () => ({ failed: true as const, reason: "relay_offline", detail: [{ provider: "ollama", outcome: "timeout" }, { provider: "strata", outcome: "free text from core" }] }))),
    );
    section.querySelector<HTMLButtonElement>(".modelhost-start")?.click();
    const text = section.querySelector("p.modelhost-text");
    await vi.waitFor(() => expect(text?.textContent).toBe(failureMessage("relay_offline").message));
    expect(section.querySelector("details.modelhost-details pre")?.textContent).toBe("code: relay_offline\nollama: timeout");
  });
});

describe("permission refused", () => {
  it("shows the permission_refused table entry as the notice", async () => {
    const state = panelState();
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: offlineFetch,
      permissions: refusingPermissions(),
      state,
      draw: () => {},
    });
    await handlers.onSave({ scheme: "http", host: "nas.lan", port: 11434, modelName: "" });
    expect(state.localModel?.notice).toBe(failureMessage("permission_refused").message);
  });
});

describe("probe failed", () => {
  it("shows the probe_failed table entry as the notice when the server does not answer", async () => {
    const state = panelState();
    const handlers = localModelHandlers({
      area: memoryArea(),
      fetchFn: offlineFetch,
      permissions: refusingPermissions(),
      state,
      draw: () => {},
    });
    await handlers.onCheck();
    expect(state.localModel?.notice).toBe(failureMessage("probe_failed").message);
  });
});
