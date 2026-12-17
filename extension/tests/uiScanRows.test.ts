// @ts-nocheck
// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_LOCAL_MODEL_SETTINGS } from "../src/localModel";
import type { PanelHandlers } from "../src/types";
import type { PanelState, ScanFailure } from "../src/sidepanelState";
import { renderScanTab } from "../src/sidepanelViews";
import { failureMessage } from "../src/ui/failureMessages";
import { SCAN_STATUS_COPY } from "../src/ui/strings";
import { SCAN_ROWS_CSS } from "../src/ui/panel/scanRowsCss";

function panelHandlers(): PanelHandlers {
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
  };
}

/** A panel state whose last scan failed with the given status; no chunk rows, so only the strip and banner show. */
function failedState(failure?: ScanFailure): PanelState {
  return {
    session: null,
    rows: [],
    status: failure === undefined ? { kind: "error", reason: "failed" } : { kind: "error", reason: "failed", failure },
    scan: { running: false, chunks: [] },
    localModel: { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS }, probe: null },
  };
}

describe("failed scan order", () => {
  it("renders no heading above the status line", () => {
    const tab = renderScanTab(failedState(), panelHandlers());
    expect(tab.querySelector("h2")).toBeNull();
    expect(tab.querySelector(".scan-strip-state")).not.toBeNull();
  });

  it("places the status line, then the error text, then Details in document order", () => {
    const tab = renderScanTab(failedState({ code: "relay_timeout", detail: [{ provider: "ollama", outcome: "timeout" }] }), panelHandlers());
    const status = tab.querySelector(".scan-strip-state");
    const error = tab.querySelector(".banner.err");
    const details = tab.querySelector("details");
    expect(status).not.toBeNull();
    expect(error).not.toBeNull();
    expect(details).not.toBeNull();
    if (status === null || error === null || details === null) return;
    expect(status.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(error.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("failed scan error text", () => {
  it("shows the failure's own cause when the failure has a code", () => {
    const detail = [{ provider: "ollama", outcome: "timeout" }];
    const tab = renderScanTab(failedState({ code: "relay_timeout", detail }), panelHandlers());
    expect(tab.querySelector(".scan-error-message")?.textContent).toBe(failureMessage("relay_timeout", detail).message);
  });

  it("shows the generic line when the failure has no reason", () => {
    const tab = renderScanTab(failedState(), panelHandlers());
    expect(tab.querySelector(".scan-error-message")?.textContent).toBe(failureMessage("unknown", []).message);
  });

  it("keeps the error banner when no scan state exists", () => {
    const state: PanelState = { ...failedState({ code: "relay_timeout", detail: [] }), scan: undefined };
    const tab = renderScanTab(state, panelHandlers());
    expect(tab.querySelector(".banner.err")?.textContent).toBe(failureMessage("relay_timeout", []).message);
  });
});

describe("scan row css", () => {
  it("has a rule for the row actions", () => {
    expect(SCAN_ROWS_CSS).toContain(".scan-results .rrow .btn");
  });

  it("uses no hex colour", () => {
    expect(SCAN_ROWS_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});

/** A panel state with a running scan and one chunk in flight. */
function runningState(): PanelState {
  return {
    session: null,
    rows: [],
    status: { kind: "scanning" },
    scan: { running: true, chunks: [{ chunkId: 0, state: "running", position: 1, total: 2 }] },
    localModel: { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS }, probe: null },
  };
}

/** A panel state with no scan and the given server link. */
function linkState(serverUp: boolean): PanelState {
  return {
    session: null,
    rows: [],
    status: { kind: "idle" },
    link: { serverUp, unsynced: 0 },
    localModel: { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS }, probe: null },
  };
}

describe("scan status slot", () => {
  it("is the first child of the running and failed trees, above the Scan page", () => {
    for (const state of [runningState(), failedState()]) {
      const tab = renderScanTab(state, panelHandlers());
      expect(tab.children[0]?.classList.contains("scan-status-slot")).toBe(true);
      expect(tab.children[1]?.querySelector("button.scan-page")).not.toBeNull();
    }
  });

  it("holds the server-unreachable banner with the Error label and copy, and no server-down paragraph", () => {
    const tab = renderScanTab(linkState(false), panelHandlers());
    const slot = tab.querySelector(".scan-status-slot");
    expect(slot?.querySelector(".banner.err .scan-error-label")?.textContent).toBe(SCAN_STATUS_COPY.errorLabel);
    expect(slot?.querySelector(".scan-error-message")?.textContent).toBe(SCAN_STATUS_COPY.serverUnreachable);
    expect(tab.querySelector("p.server-down")).toBeNull();
  });

  it("disables Scan page with the hint when the server is down", () => {
    const tab = renderScanTab(linkState(false), panelHandlers());
    expect(tab.querySelector<HTMLButtonElement>("button.scan-page")?.disabled).toBe(true);
    expect(tab.querySelector(".scan-page-hint")?.textContent).toBe(SCAN_STATUS_COPY.scanPageDisabledHint);
  });

  it("leaves Scan page enabled and holds no slot when the server is up", () => {
    const tab = renderScanTab(linkState(true), panelHandlers());
    expect(tab.querySelector<HTMLButtonElement>("button.scan-page")?.disabled).toBe(false);
    expect(tab.querySelector(".scan-page-hint")).toBeNull();
    expect(tab.querySelector(".scan-status-slot")).toBeNull();
  });
});
