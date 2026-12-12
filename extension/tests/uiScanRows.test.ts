// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_LOCAL_MODEL_SETTINGS } from "../src/localModel";
import type { PanelHandlers } from "../src/types";
import type { PanelState, ScanFailure } from "../src/sidepanelState";
import { renderScanTab } from "../src/sidepanelViews";
import { failureMessage } from "../src/ui/failureMessages";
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
  it("places the heading before the status line in document order", () => {
    const tab = renderScanTab(failedState(), panelHandlers());
    const heading = tab.querySelector("h2");
    const status = tab.querySelector(".scan-strip-state");
    expect(heading).not.toBeNull();
    expect(status).not.toBeNull();
    if (heading === null || status === null) return;
    expect(heading.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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
    expect(tab.querySelector(".banner.err")?.textContent).toBe(failureMessage("relay_timeout", detail).message);
  });

  it("shows the generic line when the failure has no reason", () => {
    const tab = renderScanTab(failedState(), panelHandlers());
    expect(tab.querySelector(".banner.err")?.textContent).toBe(failureMessage("unknown", []).message);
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
