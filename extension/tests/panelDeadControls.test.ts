import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PanelState, ScanFailure } from "../src/sidepanelState";
import { renderPanel } from "../src/sidepanel";
import { buildPanelHandlers } from "../src/sidepanelHandlers";
import type { PanelHandlers } from "../src/types";
import { renderScanTab } from "../src/sidepanelViews";
import { EMPTY_CLOUD_SETUPS_VIEW } from "../src/sidepanelCloudSetups";
import { renderTrackCreate } from "../src/ui/panel/trackCreate";
import { TRACK_BUDGET_INVALID } from "../src/ui/strings";

/** Each failure code whose banner Open Settings button names a Settings page, with that page. */
const SETTINGS_FAILURES: ReadonlyArray<{ code: string; detail: ScanFailure["detail"]; page: string }> = [
  { code: "no_cloud_key", detail: [], page: "cloudKey" },
  { code: "bad_key", detail: [], page: "cloudKey" },
  {
    code: "relay_timeout",
    detail: [{ provider: "anthropic", outcome: "not_configured" }],
    page: "cloudKey",
  },
  { code: "model_error", detail: [], page: "models" },
  { code: "permission_refused", detail: [], page: "models" },
  { code: "probe_failed", detail: [], page: "models" },
  { code: "no_engine", detail: [], page: "models" },
  { code: "http_404", detail: [], page: "connection" },
  { code: "relay_timeout_no_cloud_key", detail: [], page: "cloudKey" },
];

/** A scan that failed with the given failure, so the Scan tab shows the banner with its Open Settings button. */
function failedScan(code: string, detail: ScanFailure["detail"]): PanelState {
  return {
    session: null,
    status: { kind: "error", reason: "failed", failure: { code, detail } },
    scan: { running: false, chunks: [] },
  };
}

describe("Open Settings on the Scan tab reaches the page its failure names", () => {
  for (const { code, detail, page } of SETTINGS_FAILURES) {
    it(`a ${code} failure opens the ${page} page`, () => {
      const onOpenSettingsPage = vi.fn();
      const handlers = { onOpenSettingsPage } as unknown as PanelHandlers;
      const tab = renderScanTab(failedScan(code, detail), handlers);
      const button = tab.querySelector<HTMLButtonElement>(".scan-open-settings");
      expect(button).not.toBeNull();
      button?.click();
      expect(onOpenSettingsPage).toHaveBeenCalledOnce();
      expect(onOpenSettingsPage).toHaveBeenCalledWith(page);
    });
  }
});

describe("onOpenSettingsPage shows the Settings page in the DOM", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
    vi.restoreAllMocks();
  });

  /** Builds the real panel handlers over a scan-tab state; draw renders that state into root, as the panel does. */
  function openPanel(state: PanelState, cloudKeyOnOpen?: () => Promise<void>): PanelHandlers {
    const draw = (): void => renderPanel(root, state, handlers);
    const handlers: PanelHandlers = buildPanelHandlers({
      api: {} as never,
      state,
      tokens: {} as never,
      draw,
      send: vi.fn() as never,
      examMode: { handlers: {}, loadExamMode: () => Promise.resolve(), endInFlight: () => false } as never,
      cloudKey: { onOpen: cloudKeyOnOpen ?? vi.fn(async () => undefined) } as never,
    });
    return handlers;
  }

  const scanState = (): PanelState => ({
    session: { baseUrl: "https://example.test" } as never,
    status: { kind: "idle" },
    tab: "scan",
    scan: { running: false, chunks: [] },
  });

  it("models opens the models page on the Settings tab", async () => {
    const state = scanState();
    const handlers = openPanel(state);
    renderPanel(root, state, handlers);
    expect(root.querySelector(".models-page")).toBeNull();
    await handlers.onOpenSettingsPage?.("models");
    expect(state.tab).toBe("settings");
    expect(root.querySelector(".settings-tab .models-page")).not.toBeNull();
  });

  it("cloudKey opens the cloud key page on the Settings tab", async () => {
    const state = scanState();
    // The real cloudSetups onOpen loads the stored setups, then sets the page and draws; this stand-in does the same last step.
    const onOpen = vi.fn(async () => {
      state.settingsPage = "cloudKey";
      state.cloudSetups = EMPTY_CLOUD_SETUPS_VIEW;
      renderPanel(root, state, handlers);
    });
    const handlers = openPanel(state, onOpen);
    renderPanel(root, state, handlers);
    expect(root.querySelector(".cloud-setups")).toBeNull();
    await handlers.onOpenSettingsPage?.("cloudKey");
    expect(onOpen).toHaveBeenCalledOnce();
    expect(state.tab).toBe("settings");
    expect(root.querySelector(".settings-tab .cloud-setups")).not.toBeNull();
  });
});

describe("track create: a time budget that is not a positive whole number says why", () => {
  let form: HTMLElement;

  afterEach(() => {
    form.remove();
  });

  /** Sets one labelled input of the form by its name. */
  function setField(target: HTMLFormElement, name: string, value: string): void {
    const field = target.elements.namedItem(name);
    if (!(field instanceof HTMLInputElement)) throw new Error(`no input named ${name}`);
    field.value = value;
  }

  function submitWithBudget(minutes: string): { onCreate: ReturnType<typeof vi.fn>; target: HTMLFormElement } {
    const onCreate = vi.fn(async () => undefined);
    form = renderTrackCreate({ state: "form" }, { onCreate, onCancel: vi.fn() });
    document.body.append(form);
    const target = form as HTMLFormElement;
    setField(target, "name", "Algebra");
    setField(target, "deadline", "2026-12-31");
    setField(target, "minutes", minutes);
    target.dispatchEvent(new Event("submit", { cancelable: true }));
    return { onCreate, target };
  }

  for (const minutes of ["1.5", "-1", "abc", "0"]) {
    it(`rejects the budget "${minutes}": shows the budget line and sends nothing`, async () => {
      const { onCreate, target } = submitWithBudget(minutes);
      await vi.waitFor(() => expect(target.querySelector(".error")?.textContent).toBe(TRACK_BUDGET_INVALID));
      expect(onCreate).not.toHaveBeenCalled();
    });
  }

  it("an empty budget saves the track without a budget", async () => {
    const { onCreate, target } = submitWithBudget("");
    await vi.waitFor(() => expect(onCreate).toHaveBeenCalledOnce());
    expect(onCreate).toHaveBeenCalledWith({ name: "Algebra", goal: "", deadline: "2026-12-31" });
    expect(target.querySelector(".error")?.textContent).toBe("");
  });
});
