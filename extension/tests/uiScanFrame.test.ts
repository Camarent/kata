// @ts-nocheck
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, render } from "preact";
import type { PanelHandlers } from "../src/sidepanel";
import { TabBar } from "../src/ui/panel/TabBar";
import { SCAN_FRAME_CSS } from "../src/ui/panel/scanFrameCss";
import { renderScanTab } from "../src/sidepanelViews";
import type { PanelState } from "../src/sidepanelState";
import type { GraphPageOut } from "../src/coreClient";
import { TEXT_SCAN_RESULTS } from "../src/ui/strings";
import { DEFAULT_LOCAL_MODEL_SETTINGS } from "../src/localModel";

const GRAPH_PAGE: GraphPageOut = {
  page_key: "https://ex.test/p",
  concepts: [{ id: 7, name: "Pregel", trust: "high" }],
  contexts: [],
  mentions: [],
  points: [],
};

function handlers(): PanelHandlers {
  return {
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

describe("scan tab frame and tab order", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("div");
    document.body.append(root);
  });

  afterEach(() => {
    render(null, root);
    root.remove();
  });

  it("tab bar lists scan, courses, tracks, review in that order", () => {
    render(createElement(TabBar, { current: "scan", onTab: vi.fn() }), root);
    const order = Array.from(root.querySelectorAll(".tab"), (tab) =>
      Array.from(tab.classList).find((name) => name.startsWith("tab-")),
    );
    expect(order).toEqual([
      "tab-scan",
      "tab-courses",
      "tab-tracks",
      "tab-review",
    ]);
  });

  it("scan tab holds the Scan page button in the scan-results frame, with the empty copy before any scan", () => {
    const state: PanelState = {
      session: null,
      status: { kind: "idle" },
      localModel: { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS }, probe: null },
    };
    root.append(renderScanTab(state, handlers()));
    const frame = root.querySelector<HTMLElement>(".scan-results");
    expect(frame).not.toBeNull();
    expect(frame?.querySelector("button.scan-page")?.textContent).toBe(TEXT_SCAN_RESULTS[1]);
    expect(frame?.querySelector("p.empty")?.textContent).toBe(TEXT_SCAN_RESULTS[27]);
  });

  it("scan tab shows the graph view once a page graph is loaded", () => {
    const state: PanelState = {
      session: null,
      status: { kind: "idle" },
      graph: GRAPH_PAGE,
      localModel: { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS }, probe: null },
    };
    root.append(renderScanTab(state, handlers()));
    const frame = root.querySelector<HTMLElement>(".scan-results");
    expect(frame?.querySelector(".graph-concept .nm")?.textContent).toBe("Pregel");
    expect(frame?.querySelector("p.empty")).toBeNull();
  });

  it("scan frame CSS has a .scan-results rule and no hex colour", () => {
    expect(SCAN_FRAME_CSS).toMatch(/\.scan-results\s*\{/);
    expect(SCAN_FRAME_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(SCAN_FRAME_CSS).not.toMatch(/rgb\(|hsl\(/);
  });

  it("scan results frame has no background fill and gets a padding token", () => {
    const frame =
      SCAN_FRAME_CSS.match(/\.scan-results\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(frame).not.toMatch(/background/);
    expect(frame).toMatch(/padding:\s*var\(--space-/);
  });
});
