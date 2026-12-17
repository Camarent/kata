// @ts-nocheck
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, render } from "preact";
import type { PanelHandlers } from "../src/sidepanel";
import { TabBar } from "../src/ui/panel/TabBar";
import {
  renderScanResults,
  type ScanResultRow,
} from "../src/ui/panel/scanResults";
import type { SummaryTopicView } from "../src/ui/panel/summaryPanel";
import { SCAN_FRAME_CSS } from "../src/ui/panel/scanFrameCss";
import { renderScanTab } from "../src/sidepanelViews";
import type { PanelState } from "../src/sidepanelState";
import { DEFAULT_LOCAL_MODEL_SETTINGS } from "../src/localModel";

const ROWS: ScanResultRow[] = [
  { label: "TCP handshake", subject: "Networking basics", state: "known" },
  { label: "Subnet mask", subject: "Networking basics", state: "new" },
];

const TOPICS: SummaryTopicView[] = [
  { name: "Networking basics", conceptCount: 2 },
];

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

describe("scan-results frame and tab order", () => {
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

  it("scan-results frame holds the Scan page, the summary segment and a topic group", () => {
    root.append(
      renderScanResults(
        { status: "ready", rows: ROWS, topics: TOPICS },
        handlers(),
      ),
    );
    const frame = root.querySelector<HTMLElement>(".scan-results");
    expect(frame).not.toBeNull();
    expect(frame?.querySelector("button.scan-page")).not.toBeNull();
    const segment = frame?.querySelector(".summary-segment");
    expect(segment).not.toBeNull();
    expect(segment?.querySelector("li.rrow")).not.toBeNull();
    expect(frame?.querySelector("details.group")).not.toBeNull();
  });

  it("summary segment is absent when no topics are given", () => {
    root.append(renderScanResults({ status: "ready", rows: ROWS }, handlers()));
    expect(root.querySelector(".scan-results .summary-segment")).toBeNull();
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

  it("Scan tab shows the summary segment with a topic group inside the scan-results frame", () => {
    const state: PanelState = {
      session: null,
      rows: [
        { blockId: "b1", topic: { id: 7, category: "net", label: "Networking basics" }, known: false },
        { blockId: "b2", topic: { id: 7, category: "net", label: "Networking basics" }, known: true },
        { blockId: "b3", topic: null, known: null },
      ],
      status: { kind: "idle" },
      localModel: { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS }, probe: null },
    };
    root.append(renderScanTab(state, handlers()));
    const frame = root.querySelector<HTMLElement>(".scan-results");
    const segment = frame?.querySelector(".summary-segment");
    expect(segment).not.toBeNull();
    expect(segment?.querySelector("li.rrow .nm")?.textContent).toBe("Networking basics");
    expect(segment?.querySelector("li.rrow .cnt")?.textContent).toBe("2");
  });
});
