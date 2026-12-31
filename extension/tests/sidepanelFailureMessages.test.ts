// @ts-nocheck
// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_LOCAL_MODEL_SETTINGS } from "../src/localModel";
import { defaultModelTable } from "../src/modelLevels";
import { renderLocalModel, localModelHandlers } from "../src/sidepanelLocalModel";
import type { PanelState } from "../src/sidepanelState";
import type { StorageArea } from "../src/tokenStore";
import type { PanelHandlers } from "../src/types";
import { reviewHandlers } from "../src/sidepanelReview";
import { scanHandlers } from "../src/sidepanelScan";
import { renderScanTab } from "../src/sidepanelViews";
import { failureMessage } from "../src/ui/failureMessages";
import { statusText } from "../src/ui/panel/statusText";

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
    onOpenCoursePreview: vi.fn(async () => {}),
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
    expect(section.querySelector("details.modelhost-details pre")?.textContent).toBe("Error code: relay_offline\nollama: timeout");
  });

  it("leaves an outcome outside the failure vocabulary out of the Details text", async () => {
    const section = renderLocalModel(
      panelHandlers(vi.fn(async () => ({ failed: true as const, reason: "relay_offline", detail: [{ provider: "ollama", outcome: "timeout" }, { provider: "strata", outcome: "free text from core" }] }))),
    );
    section.querySelector<HTMLButtonElement>(".modelhost-start")?.click();
    const text = section.querySelector("p.modelhost-text");
    await vi.waitFor(() => expect(text?.textContent).toBe(failureMessage("relay_offline").message));
    expect(section.querySelector("details.modelhost-details pre")?.textContent).toBe("Error code: relay_offline\nollama: timeout");
  });

  it("shows the parse_error copy and the detail message for a parse_error failure", async () => {
    const section = renderLocalModel(
      panelHandlers(vi.fn(async () => ({ failed: true as const, reason: "parse_error", detail: [{ provider: "ollama", outcome: "parse_error", message: "Expected a JSON object" }] }))),
    );
    section.querySelector<HTMLButtonElement>(".modelhost-start")?.click();
    const text = section.querySelector("p.modelhost-text");
    await vi.waitFor(() =>
      expect(text?.textContent).toBe(
        "The model's answer could not be read. It was not in the expected format. Try again in a few minutes. Expected a JSON object",
      ),
    );
  });

  it("shows the model_error copy without a detail message for a model_error failure", async () => {
    const section = renderLocalModel(
      panelHandlers(vi.fn(async () => ({ failed: true as const, reason: "model_error", detail: [{ provider: "ollama", outcome: "model_error" }] }))),
    );
    section.querySelector<HTMLButtonElement>(".modelhost-start")?.click();
    const text = section.querySelector("p.modelhost-text");
    await vi.waitFor(() => expect(text?.textContent).toBe(failureMessage("model_error").message));
    expect(text?.textContent).not.toContain("could not be read");
  });
});

/** Runs a scan whose reply is `data` and renders the Scan tab after it. */
async function scanWithReply(data: unknown) {
  const state = panelState();
  const handlers = scanHandlers({
    api: { runtime: { sendMessage: async () => ({ ok: true as const, data }) } },
    state,
    draw: () => {},
  });
  await handlers.onScan();
  const tab = renderScanTab(state, panelHandlers(vi.fn()));
  return { state, tab };
}

describe("failed scan job", () => {
  it("shows the mapped message for the job's code and a Details text with the code", async () => {
    const { state, tab } = await scanWithReply({
      error: "job failed",
      code: "relay_timeout",
      detail: [{ provider: "ollama", outcome: "timeout" }],
    });
    const message = failureMessage("relay_timeout", [{ provider: "ollama", outcome: "timeout" }]);
    expect(statusText(state.status)).toBe(message.message);
    expect(tab.textContent).toContain(message.message);
    expect(tab.querySelector("details.scan-failed-details pre")?.textContent).toBe("Error code: relay_timeout\nollama: timeout");
  });

  it("shows blocked by rule in the Details text for a secret_blocked job", async () => {
    const { tab } = await scanWithReply({
      error: "job failed",
      code: "secret_blocked",
      detail: [{ provider: "strata", outcome: "secret_blocked", rule: "aws_access_key", found_in: "user" }],
    });
    expect(tab.querySelector("details.scan-failed-details pre")?.textContent).toBe(
      "Error code: secret_blocked\nstrata: secret_blocked\nblocked by rule aws_access_key in the page text",
    );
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
    await handlers.onSave({ scheme: "http", host: "nas.lan", port: 11434, models: defaultModelTable() });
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

describe("scan refused in exam mode", () => {
  it("shows the exam_mode copy, not the unknown copy", () => {
    const message = failureMessage("exam_mode").message;
    expect(message).toBe("This page was not scanned because exam mode is on. Scanning is off while exam mode is on. Turn exam mode off to scan.");
    expect(message).not.toBe(failureMessage("unknown").message);
  });
});

describe("each failure code has its own copy", () => {
  it.each([
    ["no_cloud_key", "No cloud model is set up. This step needs a cloud model and none is set up. Add a setup under Cloud models in Settings."],
    ["local_unreachable", "The PC worker could not be reached. It is off or cannot reach the server. Start the PC worker, then try again."],
    ["no_engine", "No model available. Set up a local model or a cloud model under Cloud models in Settings."],
  ])("%s shows its own copy", (code, copy) => {
    expect(failureMessage(code).message).toBe(copy);
    expect(failureMessage(code).message).not.toBe(failureMessage("unknown").message);
  });
});

/** Runtime fake whose panel:review replies come from `replies`, one per call in order. */
function reviewReplies(...replies: unknown[]) {
  const queue = [...replies];
  return { runtime: { sendMessage: vi.fn(async () => queue.shift()) } };
}

describe("review load producer", () => {
  it("sets reviewFailed and an error status when panel:review is refused", async () => {
    const state = panelState();
    state.tab = "scan";
    state.settingsPage = "connection";
    state.examScreen = { kind: "entry", failed: false };
    const handlers = reviewHandlers({ api: reviewReplies({ ok: false, error: "refused" }), state, draw: () => {} });
    await handlers.onReview();
    expect(state.reviewFailed).toBe(true);
    expect(state.status).toEqual({ kind: "error", reason: "failed" });
    expect(state.tab).toBe("review");
    expect(state.settingsPage).toBeNull();
    expect(state.examScreen).toBeNull();
  });

  it("clears reviewFailed and loads the rows when panel:review then answers ok", async () => {
    const state = panelState();
    const rows = [{ id: "r1" }];
    const handlers = reviewHandlers({
      api: reviewReplies({ ok: false, error: "refused" }, { ok: true, data: rows }),
      state,
      draw: () => {},
    });
    await handlers.onReview();
    expect(state.reviewFailed).toBe(true);
    await handlers.onReview();
    expect(state.reviewFailed).toBe(false);
    expect(state.review).toEqual(rows);
  });
});

describe("image request without a cloud key", () => {
  it("shows the cloud key copy for images, not the no_engine copy", () => {
    const message = failureMessage("no_engine", [], "images").message;
    expect(message).toBe("Reading images needs a cloud model set up under Cloud models in Settings.");
    expect(message).not.toBe(failureMessage("no_engine").message);
  });
});
