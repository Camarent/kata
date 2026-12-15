import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, render } from "preact";
import type { PanelHandlers } from "../src/sidepanel";
import { renderScanResults, ScanResultsView, type ScanResultRow } from "../src/ui/panel/scanResults";
import { renderSummaryPanel, type SummaryTopicView } from "../src/ui/panel/summaryPanel";
import { PANEL_CSS } from "../src/ui/panelCss";
import { failureMessage } from "../src/ui/failureMessages";
import { userMessage } from "../src/ui/userMessage";
import {
  INLINE_PENDING_COPY,
  TEXT_CONN_DETAIL,
  TEXT_SCAN_RESULTS,
  TEXT_SUMMARY_PANEL,
} from "../src/ui/strings";

const LONG_LABEL =
  "Transmission control protocol three-way handshake with synchronise and acknowledge packets, retransmission timers and congestion window growth";

const ROWS: ScanResultRow[] = [
  { label: "TCP handshake", subject: "Networking basics", state: "known" },
  { label: LONG_LABEL, subject: "Networking basics", state: "learning" },
  { label: "Subnet mask", subject: "Networking basics", state: "new" },
];

const TOPICS: SummaryTopicView[] = [
  { name: "Networking basics", conceptCount: 4 },
  { name: LONG_LABEL, conceptCount: 2 },
];

function handlers(overrides: Partial<PanelHandlers> = {}): PanelHandlers {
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
    ...overrides,
  };
}

/** Button (native or wa-button) with the given visible text inside root; fails the test when there is none. */
function buttonNamed(root: HTMLElement, text: string): HTMLElement {
  const found = [...root.querySelectorAll<HTMLElement>("button, wa-button")].find((b) => b.textContent === text);
  if (found === undefined) throw new Error(`no button "${text}"`);
  return found;
}

describe("scan results screen", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("no heading, then the Scan page button and the empty text when no scan yet", () => {
    const h = handlers();
    root.append(renderScanResults({ status: "empty", rows: [] }, h));
    expect(root.querySelector("h2")).toBeNull();
    expect(root.querySelector(".empty")?.textContent).toBe(TEXT_SCAN_RESULTS[27]);
    expect(root.querySelector("ul")).toBeNull();
    buttonNamed(root, TEXT_SCAN_RESULTS[1]).click();
    expect(h.onScan).toHaveBeenCalledOnce();
  });

  it("Scan page button is primary and enabled when no disabled hint is given", () => {
    root.append(renderScanResults({ status: "empty", rows: [] }, handlers()));
    const button = root.querySelector<HTMLElement>("button.scan-page");
    expect(button?.classList.contains("primary")).toBe(true);
    expect(button?.hasAttribute("disabled")).toBe(false);
    expect(root.querySelector(".scan-page-hint")).toBeNull();
  });

  it("disabled hint disables the Scan page button and shows the hint beside it", () => {
    const h = handlers();
    root.append(renderScanResults({ status: "empty", rows: [], scanDisabledHint: "Open a course page first." }, h));
    const button = root.querySelector<HTMLElement>("button.scan-page");
    expect(button?.hasAttribute("disabled")).toBe(true);
    expect(root.querySelector(".scan-page-hint")?.textContent).toBe("Open a course page first.");
  });

  it("loading renders an empty loading placeholder with no caption and no progress bar", () => {
    root.append(renderScanResults({ status: "loading", rows: [] }, handlers()));
    const placeholder = root.querySelector(".loading");
    expect(placeholder).not.toBeNull();
    expect(placeholder?.textContent).toBe("");
    expect(root.querySelector("wa-progress-bar")).toBeNull();
  });

  it("ready list sorts by name A to Z, then Z to A from the sort buttons", async () => {
    root.append(renderScanResults({ status: "ready", rows: ROWS }, handlers()));
    const firstRow = (): string | undefined => root.querySelector(".rows li")?.textContent ?? undefined;
    expect(firstRow()).toContain("TCP handshake");
    expect(root.querySelector(".sort-up")?.getAttribute("aria-pressed")).toBe("false");
    expect(root.querySelector(".sort-up")?.textContent).toBe("A to Z");
    expect(root.querySelector(".sort-down")?.textContent).toBe("Z to A");
    (root.querySelector(".sort-up") as HTMLElement).click();
    await vi.waitFor(() => expect(firstRow()).toContain("Subnet mask"));
    (root.querySelector(".sort-down") as HTMLElement).click();
    await vi.waitFor(() => expect(firstRow()).toContain("Transmission control protocol"));
    expect(root.querySelector(".sort-down")?.getAttribute("aria-pressed")).toBe("true");
  });

  it("error shows the scan failure text in the error banner", () => {
    root.append(renderScanResults({ status: "error", rows: [] }, handlers()));
    const banner = root.querySelector(".banner.err");
    expect(banner?.textContent).toBe(TEXT_SCAN_RESULTS[29]);
  });

  it("error banner shows the mapped message when the caller gives one", () => {
    root.append(renderScanResults({ status: "error", rows: [], message: failureMessage("http_401").message }, handlers()));
    expect(root.querySelector(".banner.err")?.textContent).toBe(failureMessage("http_401").message);
  });

  it("offline shows the server-down text in the warn banner", () => {
    root.append(renderScanResults({ status: "offline", rows: [] }, handlers()));
    expect(root.querySelector(".banner.warn")?.textContent).toBe(TEXT_SCAN_RESULTS[30]);
  });

  it("ready lists one row per concept with its state badge", () => {
    root.append(renderScanResults({ status: "ready", rows: ROWS }, handlers()));
    const rows = [...root.querySelectorAll("li.rrow")];
    expect(rows).toHaveLength(3);
    expect(rows[0]?.querySelector(".badge")?.textContent).toBe(TEXT_SCAN_RESULTS[15]);
    expect(rows[1]?.querySelector(".badge")?.textContent).toBe(TEXT_SCAN_RESULTS[16]);
    expect(rows[2]?.querySelector(".badge")?.textContent).toBe(TEXT_SCAN_RESULTS[17]);
    // Each state badge carries its state class: the class the panelCss chip tint and border key on.
    expect(rows[0]?.querySelector("wa-badge.badge.known")).not.toBeNull();
    expect(rows[1]?.querySelector("wa-badge.badge.learning")).not.toBeNull();
    expect(rows[2]?.querySelector("wa-badge.badge.new")).not.toBeNull();
  });

  it("I know this on a tagged row calls onKnown with its topic id, then shows the badge known and no button", async () => {
    const h = handlers();
    root.append(
      renderScanResults(
        { status: "ready", rows: [{ label: "Subnet mask", subject: "Networking basics", state: "new", topicId: 7 }] },
        h,
      ),
    );
    const button = root.querySelector<HTMLElement>("li.rrow wa-button");
    expect(button?.textContent).toBe(INLINE_PENDING_COPY.knownIKnowThis);
    button?.click();
    await vi.waitFor(() => expect(root.querySelector(".note")?.textContent).toBe(INLINE_PENDING_COPY.knownSaved));
    expect(h.onKnown).toHaveBeenCalledWith(7, undefined);
    expect(root.querySelector(".badge")?.textContent).toBe(TEXT_SCAN_RESULTS[15]);
    expect(root.querySelector("li.rrow wa-button")).toBeNull();
  });

  it("a row with a conceptId shows the state icons; a state icon calls onSetConcept with the concept and state", async () => {
    const h = handlers();
    root.append(
      renderScanResults(
        {
          status: "ready",
          rows: [{ label: "Subnet mask", subject: "Networking basics", state: "new", conceptId: 5 }],
        },
        h,
      ),
    );
    const icons = [...root.querySelectorAll<HTMLElement>("li.rrow .state-icons wa-button")];
    expect(icons.map((button) => button.getAttribute("aria-label"))).toEqual(["New", "Learning", "Known"]);
    icons[1]?.click();
    await vi.waitFor(() => expect(h.onSetConcept).toHaveBeenCalledWith(5, "learning"));
  });

  it("pressing the Known icon on a tagged new row removes the I know this button", async () => {
    const h = handlers();
    root.append(
      renderScanResults(
        {
          status: "ready",
          rows: [{ label: "Subnet mask", subject: "Networking basics", state: "new", topicId: 7, conceptId: 5 }],
        },
        h,
      ),
    );
    expect(root.querySelector("li.rrow wa-button.btn")).not.toBeNull();
    root.querySelector<HTMLElement>("li.rrow .state-icons wa-button[aria-label='Known']")?.click();
    await vi.waitFor(() => expect(h.onSetConcept).toHaveBeenCalledWith(5, "known"));
    await vi.waitFor(() => expect(root.querySelector("li.rrow wa-button.btn")).toBeNull());
    expect(root.querySelector(".badge.known")).not.toBeNull();
  });

  it("a known tagged row pressed New shows the I know this button again", async () => {
    const h = handlers();
    root.append(
      renderScanResults(
        {
          status: "ready",
          rows: [{ label: "Subnet mask", subject: "Networking basics", state: "known", topicId: 7, conceptId: 5 }],
        },
        h,
      ),
    );
    expect(root.querySelector("li.rrow wa-button.btn")).toBeNull();
    root.querySelector<HTMLElement>("li.rrow .state-icons wa-button[aria-label='New']")?.click();
    await vi.waitFor(() => expect(h.onSetConcept).toHaveBeenCalledWith(5, "new"));
    await vi.waitFor(() => expect(root.querySelector("li.rrow wa-button.btn")).not.toBeNull());
    expect(root.querySelector(".badge.new")).not.toBeNull();
  });

  it("a state icon press that fails shows an error note and keeps the badge unchanged", async () => {
    const h = handlers({
      onSetConcept: vi.fn(async () => {
        throw new Error("core down");
      }),
    });
    root.append(
      renderScanResults(
        {
          status: "ready",
          rows: [{ label: "Subnet mask", subject: "Networking basics", state: "new", conceptId: 5 }],
        },
        h,
      ),
    );
    root.querySelector<HTMLElement>("li.rrow .state-icons wa-button[aria-label='Known']")?.click();
    await vi.waitFor(() =>
      expect(root.querySelector(".state-icons .note")?.textContent).toBe(userMessage(new Error("core down"))),
    );
    expect(root.querySelector(".badge.new")).not.toBeNull();
    expect(root.querySelector(".badge.known")).toBeNull();
  });

  it("a re-render with the same state and a new conceptId writes the state icon press to the new concept", async () => {
    const h = handlers();
    const host = document.createElement("div");
    root.append(host);
    const row = (conceptId: number): ScanResultRow => ({
      label: "Subnet mask",
      subject: "Networking basics",
      state: "new",
      conceptId,
    });
    render(createElement(ScanResultsView, { status: "ready", rows: [row(5)], handlers: h }), host);
    render(createElement(ScanResultsView, { status: "ready", rows: [row(9)], handlers: h }), host);
    root.querySelector<HTMLElement>("li.rrow .state-icons wa-button[aria-label='Known']")?.click();
    await vi.waitFor(() => expect(h.onSetConcept).toHaveBeenCalledWith(9, "known"));
    expect(h.onSetConcept).not.toHaveBeenCalledWith(5, "known");
  });

  it("a row without a conceptId shows no state icons", () => {
    root.append(renderScanResults({ status: "ready", rows: ROWS }, handlers()));
    expect(root.querySelector(".state-icons")).toBeNull();
  });

  it("failedCount above 0 shows one failure line with the count", () => {
    root.append(renderScanResults({ status: "ready", rows: ROWS, failedCount: 2 }, handlers()));
    const lines = [...root.querySelectorAll("p.failed")];
    expect(lines).toHaveLength(1);
    expect(lines[0]?.textContent).toBe(`${TEXT_SCAN_RESULTS[32]} 2`);
  });

  it("failedCount 0 or unset shows no failure line", () => {
    root.append(renderScanResults({ status: "ready", rows: ROWS, failedCount: 0 }, handlers()));
    expect(root.querySelector("p.failed")).toBeNull();
  });

  it("long labels carry the clamp2 class and show their first noun phrase", () => {
    root.append(renderScanResults({ status: "ready", rows: ROWS }, handlers()));
    const labels = [...root.querySelectorAll<HTMLElement>(".nm")];
    expect(labels.every((node) => node.classList.contains("clamp2"))).toBe(true);
    expect(labels[1]?.textContent).toBe(
      "Transmission control protocol three-way handshake with synchronise and acknowledge packets",
    );
    expect(ROWS[1]?.label).toBe(LONG_LABEL);
  });

  it("ready draws one results list for one subject", () => {
    root.append(renderScanResults({ status: "ready", rows: ROWS }, handlers()));
    expect(root.querySelectorAll("ul")).toHaveLength(1);
  });

  it("each subject group is a details element, open, whose summary shows the subject and its count", () => {
    const rows: ScanResultRow[] = [
      { label: "Subnet mask", subject: "Networking basics", state: "new" },
      { label: "Virtual memory", subject: "Operating systems", state: "new" },
      { label: "TCP handshake", subject: "Networking basics", state: "known" },
    ];
    root.append(renderScanResults({ status: "ready", rows }, handlers()));
    const groups = [...root.querySelectorAll<HTMLDetailsElement>("details.group")];
    expect(groups).toHaveLength(2);
    expect(groups[0]?.open).toBe(true);
    expect(groups[0]?.querySelector("summary")?.textContent).toBe("Networking basics 2");
    expect(groups[1]?.querySelector("summary")?.textContent).toBe("Operating systems 1");
    expect(groups[0]?.querySelectorAll("li.rrow")).toHaveLength(2);
  });

  it("a label over six words is shown cut at its first clause boundary, the stored label unchanged", () => {
    const row: ScanResultRow = {
      label: "Transmission control protocol, a set of rules for reliable delivery of data",
      subject: "Networking basics",
      state: "new",
    };
    root.append(renderScanResults({ status: "ready", rows: [row] }, handlers()));
    expect(root.querySelector(".nm")?.textContent).toBe("Transmission control protocol");
    expect(row.label).toBe("Transmission control protocol, a set of rules for reliable delivery of data");
  });

  it("a short label ending in a period shows without the period", () => {
    const row: ScanResultRow = { label: "Subnet mask.", subject: "Networking basics", state: "new" };
    root.append(renderScanResults({ status: "ready", rows: [row] }, handlers()));
    expect(root.querySelector(".nm")?.textContent).toBe("Subnet mask");
  });

  it("clamp2 is a two-line clamp in the panel stylesheet", () => {
    expect(PANEL_CSS).toMatch(/\.clamp2\s*\{[^}]*-webkit-line-clamp:\s*2;/);
  });
});

describe("summary panel screen", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("title and page text summary heading always show", () => {
    root.append(renderSummaryPanel({ status: "empty", topics: [] }));
    expect(root.querySelector("h2")?.textContent).toBe(TEXT_SUMMARY_PANEL[0]);
    expect(root.querySelector("h3")?.textContent).toBe(TEXT_SUMMARY_PANEL[1]);
  });

  it("empty asks for a scan first and lists no topics", () => {
    root.append(renderSummaryPanel({ status: "empty", topics: [] }));
    expect(root.querySelector(".empty")?.textContent).toBe(TEXT_SUMMARY_PANEL[4]);
    expect(root.querySelector("ul")).toBeNull();
  });

  it("loading shows the writing text", () => {
    root.append(renderSummaryPanel({ status: "loading", topics: [] }));
    expect(root.querySelector(".loading")?.textContent).toBe(TEXT_SUMMARY_PANEL[5]);
  });

  it("error shows the write-failure text in the error banner", () => {
    root.append(renderSummaryPanel({ status: "error", topics: [] }));
    expect(root.querySelector(".banner.err")?.textContent).toBe(TEXT_SUMMARY_PANEL[6]);
  });

  it("summary panel offline shows the server-down text in the warn banner", () => {
    root.append(renderSummaryPanel({ status: "offline", topics: [] }));
    expect(root.querySelector(".banner.warn")?.textContent).toBe(TEXT_CONN_DETAIL[1]);
  });

  it("ready lists each topic with its concept count and the long name clamped", () => {
    root.append(renderSummaryPanel({ status: "ready", topics: TOPICS, onAddTopic: vi.fn() }));
    const rows = [...root.querySelectorAll("li.rrow")];
    expect(rows).toHaveLength(2);
    expect(rows[0]?.querySelector(".cnt")?.textContent).toBe("4");
    expect(rows[1]?.querySelector(".nm")?.textContent).toBe(LONG_LABEL);
    expect(rows[1]?.querySelector(".nm")?.classList.contains("clamp2")).toBe(true);
  });

  it("Add all concepts of topic passes the topic name", () => {
    const onAddTopic = vi.fn();
    root.append(renderSummaryPanel({ status: "ready", topics: TOPICS, onAddTopic }));
    buttonNamed(root, TEXT_SUMMARY_PANEL[8]).click();
    expect(onAddTopic).toHaveBeenCalledWith("Networking basics");
  });

  it("Back to scan results calls onBack when present, hidden otherwise", () => {
    const onBack = vi.fn();
    root.append(renderSummaryPanel({ status: "empty", topics: [], onBack }));
    buttonNamed(root, TEXT_SUMMARY_PANEL[7]).click();
    expect(onBack).toHaveBeenCalledOnce();
    root.replaceChildren(renderSummaryPanel({ status: "empty", topics: [] }));
    expect(root.querySelector(".back")).toBeNull();
  });
});
