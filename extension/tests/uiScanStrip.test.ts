// @ts-nocheck
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPanel, type PanelHandlers, type PanelState } from "../src/sidepanel";
import type { ConceptScanResult } from "../src/conceptScan";
import { applyScanProgress, scanHandlers } from "../src/sidepanelScan";
import { failureMessage } from "../src/ui/failureMessages";
import { renderScanStrip, type ScanStripChunk } from "../src/ui/panel/scanStrip";
import { PIN_TEXT, SCAN_STATUS_COPY, STRIP_PENDING_COPY } from "../src/ui/strings";

const session = { baseUrl: "http://localhost:8000" };

function handlers(overrides: Partial<PanelHandlers> = {}): PanelHandlers {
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
    ...overrides,
  };
}

/** One chunk's progress with the given fields; index and total default to the chunk's place. */
function chunk(id: number, state: ScanStripChunk["state"], extra: Partial<ScanStripChunk> = {}): ScanStripChunk {
  return { chunkId: id, state, position: id + 1, total: 3, ...extra };
}

describe("scan strip", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("while running it is one strip element with state, chunk n of m, provider and model, and Stop calls onStop", () => {
    const onStop = vi.fn();
    root.append(
      renderScanStrip({
        running: true,
        chunks: [
          chunk(0, "done", { provider: "ollama", model: "qwen", total: 2 }),
          chunk(1, "running", { position: 2, total: 2 }),
        ],
        onStop,
        onRetryChunk: vi.fn(),
      }),
    );
    const strips = root.querySelectorAll(".scan-strip");
    expect(strips).toHaveLength(1);
    const strip = strips[0];
    expect(strip.querySelector(".scan-strip-state")?.textContent).toBe(SCAN_STATUS_COPY.state.scanning);
    expect(strip.querySelector(".scan-strip-chunk")?.textContent).toBe("1 of 2 done");
    const model = strip.querySelector(".scan-strip-model")?.textContent ?? "";
    expect(model).toContain("ollama");
    expect(model).toContain("qwen");
    const stop = [...strip.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === PIN_TEXT.stop);
    expect(stop).toBeDefined();
    stop!.click();
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("when done it shows the done state and no Stop button", () => {
    root.append(
      renderScanStrip({
        running: false,
        chunks: [chunk(0, "done", { provider: "ollama", model: "qwen", position: 1, total: 1 })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
      }),
    );
    expect(root.querySelector(".scan-strip-state")?.textContent).toBe(SCAN_STATUS_COPY.state.done);
    expect(root.querySelector(".scan-strip button")).toBeNull();
  });

  it("the total is the largest event total, so one waiting chunk of total 3 reads 0 of 3 and two chunks still read 0 of 3", () => {
    root.append(renderScanStrip({ running: true, chunks: [chunk(0, "waiting")], onStop: vi.fn(), onRetryChunk: vi.fn() }));
    expect(root.querySelector(".scan-strip-chunk")?.textContent).toBe("0 of 3 done");
    root.replaceChildren();
    root.append(
      renderScanStrip({
        running: true,
        chunks: [chunk(0, "waiting"), chunk(1, "waiting", { position: 2 })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
      }),
    );
    expect(root.querySelector(".scan-strip-chunk")?.textContent).toBe("0 of 3 done");
  });

  it("after Stop it shows the stopped state, and the done chunk stays", () => {
    root.append(
      renderScanStrip({
        running: false,
        stopped: true,
        chunks: [chunk(0, "done", { provider: "ollama", model: "qwen", position: 1, total: 1 })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
      }),
    );
    expect(root.querySelector(".scan-strip-state")?.textContent).toBe(SCAN_STATUS_COPY.state.stopped);
    expect(root.querySelector(".scan-strip-chunk")?.textContent).toBe("1 of 1 done");
  });

  it("one row per failed chunk only, with its number, the mapped message and a Retry button that re-runs that chunk", () => {
    const onRetryChunk = vi.fn();
    root.append(
      renderScanStrip({
        running: true,
        chunks: [chunk(0, "waiting"), chunk(1, "running"), chunk(2, "done"), chunk(3, "failed", { failedCode: "relay_timeout", position: 4, total: 4 })],
        onStop: vi.fn(),
        onRetryChunk,
      }),
    );
    const rows = [...root.querySelectorAll("li.scan-failed-chunk")];
    expect(rows).toHaveLength(1);
    expect(rows[0].querySelector(".scan-failed-number")?.textContent).toBe(`${PIN_TEXT.chunk} 4 ${PIN_TEXT.of} 4`);
    expect(rows[0].querySelector(".scan-failed-reason")?.textContent).toBe(
      "The PC worker did not answer in time. It is busy or too slow for this request. Try again in a few minutes.",
    );
    const retry = rows[0].querySelector<HTMLButtonElement>("button.scan-retry");
    expect(retry).not.toBeNull();
    retry!.click();
    expect(onRetryChunk).toHaveBeenCalledTimes(1);
    expect(onRetryChunk).toHaveBeenCalledWith(3);
  });

  it("a failed chunk's Details holds the code and the provider outcomes, and the message names neither", () => {
    root.append(
      renderScanStrip({
        running: false,
        chunks: [
          chunk(1, "done"),
          chunk(0, "failed", {
            failedCode: "relay_timeout",
            failedDetail: [
              { provider: "local", outcome: "timeout" },
              { provider: "anthropic", outcome: "not_configured" },
            ],
          }),
        ],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
      }),
    );
    const row = root.querySelector("li.scan-failed-chunk");
    const details = row?.querySelector<HTMLDetailsElement>("details.scan-failed-details");
    expect(details?.querySelector("summary")?.textContent).toBe(STRIP_PENDING_COPY.details);
    expect(details?.querySelector("pre")?.textContent).toBe("Error code: relay_timeout\nlocal: timeout\nanthropic: not_configured\nChunk: 1 of 3");
    const reason = row?.querySelector(".scan-failed-reason")?.textContent ?? "";
    expect(reason).toBe(
      "The PC worker did not answer in time. No cloud key was set, so there was no fallback to a cloud model. Add a cloud key in Settings, then try again.",
    );
    for (const name of ["relay_timeout", "local", "timeout", "not_configured", "code:"]) {
      expect(reason, name).not.toContain(name);
    }
  });

  it("a failed chunk without a stored code reads the unknown copy", () => {
    root.append(renderScanStrip({ running: false, chunks: [chunk(1, "done"), chunk(0, "failed")], onStop: vi.fn(), onRetryChunk: vi.fn() }));
    expect(root.querySelector(".scan-failed-reason")?.textContent).toBe(failureMessage("unknown").message);
  });

  it("a no_engine chunk with the images note reads the images copy", () => {
    root.append(
      renderScanStrip({
        running: false,
        chunks: [chunk(1, "done"), chunk(0, "failed", { failedCode: "no_engine" })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
        engineMissing: "images",
      }),
    );
    expect(root.querySelector(".scan-failed-reason")?.textContent).toBe("Reading images needs a cloud key.");
  });

  it("a no_engine chunk with no note keeps the generic copy", () => {
    root.append(
      renderScanStrip({
        running: false,
        chunks: [chunk(1, "done"), chunk(0, "failed", { failedCode: "no_engine" })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
        engineMissing: null,
      }),
    );
    expect(root.querySelector(".scan-failed-reason")?.textContent).toBe(failureMessage("no_engine").message);
    expect(root.querySelector(".scan-failed-reason")?.textContent).not.toBe("Reading images needs a cloud key.");
  });

  it("a partly failed scan says how many chunks succeeded of the total", () => {
    root.append(
      renderScanStrip({
        running: false,
        chunks: [chunk(0, "done", { position: 1, total: 3 }), chunk(1, "failed", { failedCode: "relay_offline", position: 2, total: 3 }), chunk(2, "done", { position: 3, total: 3 })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
      }),
    );
    expect(root.querySelector(".scan-strip-chunk")?.textContent).toBe("2 of 3 done");
  });

  it("a scan with no failed chunk does not say how many chunks succeeded", () => {
    root.append(renderScanStrip({ running: false, chunks: [chunk(0, "done", { position: 1, total: 2 })], onStop: vi.fn(), onRetryChunk: vi.fn() }));
    expect(root.querySelector(".scan-strip-succeeded")).toBeNull();
  });

  it("no failed chunk means no failed-chunk rows", () => {
    root.append(
      renderScanStrip({
        running: true,
        chunks: [chunk(0, "running"), chunk(1, "done")],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
      }),
    );
    expect(root.querySelector(".scan-failed")).toBeNull();
  });

  it("two failed chunks show the count 2 and a Retry failed chunks button that calls the handler once", () => {
    const onRetryFailed = vi.fn();
    root.append(
      renderScanStrip({
        running: false,
        chunks: [chunk(0, "failed", { failedCode: "relay_timeout" }), chunk(1, "done"), chunk(2, "failed", { failedCode: "relay_offline" })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
        onRetryFailed,
      }),
    );
    expect(root.querySelector(".scan-failed-count")?.textContent).toBe(`2 ${STRIP_PENDING_COPY.failedCount}`);
    const retryFailed = [...root.querySelectorAll<HTMLButtonElement>(".scan-strip button")].find((b) => b.textContent === STRIP_PENDING_COPY.retryFailed);
    expect(retryFailed).toBeDefined();
    retryFailed!.click();
    expect(onRetryFailed).toHaveBeenCalledTimes(1);
  });

  it("zero failed chunks show neither the count nor the Retry failed chunks button", () => {
    root.append(
      renderScanStrip({
        running: false,
        chunks: [chunk(0, "done", { position: 1, total: 2 }), chunk(1, "done", { position: 2, total: 2 })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
        onRetryFailed: vi.fn(),
      }),
    );
    expect(root.querySelector(".scan-failed-count")).toBeNull();
    expect(root.querySelector(".scan-retry-failed")).toBeNull();
  });

  it("two progress messages while the scan runs update the strip above the results", () => {
    const state: PanelState = { session, rows: [], status: { kind: "scanning" }, scan: { running: true, chunks: [] } };
    applyScanProgress(state, { type: "scan:progress", chunkId: 0, state: "running", index: 0, position: 1, total: 2 });
    applyScanProgress(state, {
      type: "scan:progress",
      chunkId: 1,
      state: "done",
      index: 1, position: 2,
      total: 2,
      provider: "ollama",
      model: "qwen",
    });
    renderPanel(root, state, handlers());
    const strip = root.querySelector(".scan-strip");
    expect(strip).not.toBeNull();
    expect(strip!.querySelector(".scan-strip-chunk")?.textContent).toBe("1 of 2 done");
    expect(strip!.querySelector(".scan-strip-state")?.textContent).toBe(SCAN_STATUS_COPY.state.scanning);
    // The strip sits above the results screen.
    const screen = root.querySelector("section.scan-results");
    expect(screen).not.toBeNull();
    expect(strip!.compareDocumentPosition(screen) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a progress message re-sent for one chunk replaces its state instead of adding a row", () => {
    const state: PanelState = { session, rows: [], status: { kind: "scanning" }, scan: { running: true, chunks: [] } };
    applyScanProgress(state, { type: "scan:progress", chunkId: 0, state: "running", index: 0, position: 1, total: 1 });
    applyScanProgress(state, { type: "scan:progress", chunkId: 0, state: "failed", index: 0, position: 1, total: 1, failedCode: "relay_timeout" });
    applyScanProgress(state, { type: "scan:progress", chunkId: 1, state: "done", index: 1, position: 2, total: 2 });
    renderPanel(root, state, handlers());
    expect(root.querySelectorAll(".scan-strip")).toHaveLength(1);
    expect(root.querySelectorAll("li.scan-failed-chunk")).toHaveLength(1);
    expect(root.querySelector(".scan-failed-reason")?.textContent).toBe(failureMessage("relay_timeout").message);
  });

  it("a skipped chunk is not counted in the total: the scan ends when every planned chunk is final", () => {
    const state: PanelState = { session, rows: [], status: { kind: "scanning" }, scan: { running: true, chunks: [] } };
    applyScanProgress(state, { type: "scan:progress", chunkId: 0, state: "waiting", index: 0, position: 1, total: 1 });
    applyScanProgress(state, { type: "scan:progress", chunkId: 1, state: "skipped", index: 1, total: 1 });
    applyScanProgress(state, { type: "scan:progress", chunkId: 0, state: "running", index: 0, position: 1, total: 1 });
    expect(state.scan?.running).toBe(true);
    applyScanProgress(state, { type: "scan:progress", chunkId: 0, state: "done", index: 0, position: 1, total: 1 });
    expect(state.scan?.running).toBe(false);
  });

  it("progress from a scan the panel did not start still drives the strip until the scan ends", () => {
    const state: PanelState = { session, rows: [], status: { kind: "idle" } };
    applyScanProgress(state, { type: "scan:progress", chunkId: 0, state: "waiting", index: 0, position: 1, total: 2 });
    applyScanProgress(state, { type: "scan:progress", chunkId: 1, state: "waiting", index: 1, position: 2, total: 2 });
    applyScanProgress(state, { type: "scan:progress", chunkId: 0, state: "done", index: 0, position: 1, total: 2, provider: "ollama", model: "qwen" });
    applyScanProgress(state, { type: "scan:progress", chunkId: 1, state: "running", index: 1, position: 2, total: 2 });
    expect(state.scan?.running).toBe(true);
    renderPanel(root, state, handlers());
    const strip = root.querySelector(".scan-strip");
    expect(strip).not.toBeNull();
    expect(strip!.querySelector(".scan-strip-chunk")?.textContent).toBe("1 of 2 done");
    expect(strip!.querySelector(".scan-strip-model")?.textContent).toContain("ollama");
    expect(strip!.querySelector(".scan-strip-state")?.textContent).toBe(SCAN_STATUS_COPY.state.scanning);
    // The scan ends once every chunk is final; a stale event after that changes nothing.
    applyScanProgress(state, { type: "scan:progress", chunkId: 1, state: "done", index: 1, position: 2, total: 2 });
    expect(state.scan?.running).toBe(false);
    applyScanProgress(state, { type: "scan:progress", chunkId: 1, state: "running", index: 1, position: 2, total: 2 });
    expect(state.scan?.chunks.find((chunk) => chunk.chunkId === 1)?.state).toBe("done");
  });

  it("a scan whose planned chunks skip chunk 0 still opens the strip on its first waiting event", () => {
    const state: PanelState = { session, rows: [], status: { kind: "idle" } };
    applyScanProgress(state, { type: "scan:progress", chunkId: 5, state: "waiting", index: 5, position: 1, total: 2 });
    applyScanProgress(state, { type: "scan:progress", chunkId: 9, state: "waiting", index: 9, position: 2, total: 2 });
    expect(state.scan?.running).toBe(true);
    applyScanProgress(state, { type: "scan:progress", chunkId: 5, state: "running", index: 5, position: 1, total: 2 });
    expect(state.scan?.chunks.find((chunk) => chunk.chunkId === 5)?.state).toBe("running");
    applyScanProgress(state, { type: "scan:progress", chunkId: 5, state: "done", index: 5, position: 1, total: 2 });
    applyScanProgress(state, { type: "scan:progress", chunkId: 9, state: "failed", index: 9, position: 2, total: 2 });
    expect(state.scan?.running).toBe(false);
    // A second scan of the same page, starting again at chunk 5, opens a new strip instead of being dropped.
    applyScanProgress(state, { type: "scan:progress", chunkId: 5, state: "waiting", index: 5, position: 1, total: 2 });
    expect(state.scan?.running).toBe(true);
    expect(state.scan?.chunks.map((chunk) => chunk.chunkId)).toEqual([5]);
  });

  it("rows of a finished chunk show while the scan still runs", () => {
    const state: PanelState = { session, rows: [], status: { kind: "scanning" }, scan: { running: true, chunks: [] } };
    applyScanProgress(state, { type: "scan:progress", chunkId: 0, state: "running", index: 0, position: 1, total: 2 });
    applyScanProgress(state, {
      type: "scan:progress",
      chunkId: 0,
      state: "done",
      index: 0, position: 1,
      total: 2,
      target: { topicId: 7, area: "math", topic: "Algebra" },
      blocks: [{ blockId: "b1", concepts: [{ name: "x", state: "new" }] }] as never,
    });
    renderPanel(root, state, handlers());
    expect(root.querySelectorAll("section.scan-results .groups ul.rows li")).toHaveLength(1);
    expect(root.querySelector(".scan-strip-state")?.textContent).toBe(SCAN_STATUS_COPY.state.scanning);
    applyScanProgress(state, { type: "scan:progress", chunkId: 1, state: "done", index: 1, position: 2, total: 2, target: { topicId: 7, area: "math", topic: "Algebra" }, blocks: [{ blockId: "b2", concepts: [] }] as never });
    renderPanel(root, state, handlers());
    expect(root.querySelectorAll("section.scan-results .groups ul.rows li")).toHaveLength(2);
  });

  it("a failed scan renders no heading, and the strip carries the failure reason", () => {
    const state: PanelState = {
      session,
      rows: [],
      status: { kind: "error", reason: "failed", failure: { code: "relay_timeout", detail: [] } },
      scan: { running: false, chunks: [chunk(0, "failed", { failedCode: "relay_timeout" })] },
    };
    renderPanel(root, state, handlers());
    const strip = root.querySelector(".scan-strip");
    expect(root.querySelector("section.scan-results h2")).toBeNull();
    expect(strip).not.toBeNull();
    expect(root.querySelector(".scan-strip-wrap .scan-error-message")?.textContent).toBe(failureMessage("relay_timeout").message);
  });

  it("a failed scan's Details block shows the failed job's id and time when the failure stored them", () => {
    const state: PanelState = {
      session,
      rows: [],
      status: { kind: "error", reason: "failed", failure: { code: "relay_timeout", detail: [], jobId: 42, time: "2026-12-14T10:11:12.000Z" } },
      scan: { running: false, chunks: [chunk(0, "failed", { failedCode: "relay_timeout" })] },
    };
    renderPanel(root, state, handlers());
    const pre = root.querySelector(".scan-strip-wrap details.scan-failed-details pre");
    expect(pre?.textContent).toContain("Job: 42");
    expect(pre?.textContent).toContain("Time: 2026-12-14T10:11:12.000Z");
  });

  it("a failure without a stored job shows no Job or Time line in the Details block", () => {
    const state: PanelState = {
      session,
      rows: [],
      status: { kind: "error", reason: "failed", failure: { code: "relay_timeout", detail: [] } },
      scan: { running: false, chunks: [chunk(0, "failed", { failedCode: "relay_timeout" })] },
    };
    renderPanel(root, state, handlers());
    const pre = root.querySelector(".scan-strip-wrap details.scan-failed-details pre");
    expect(pre?.textContent).not.toContain("Job:");
    expect(pre?.textContent).not.toContain("Time:");
  });

  it("the generic no-reason text shows for a failure with no stored code, and not for a known code", () => {
    expect(failureMessage("relay_timeout").message).not.toContain(SCAN_STATUS_COPY.noReason);
    expect(failureMessage("unknown").message).toContain(SCAN_STATUS_COPY.noReason);
  });

  it("running, failed and done states share one strip shape: state, chunk, then model", () => {
    const shape = (strip: Element | null): string[] =>
      Array.from(strip?.querySelectorAll(".scan-strip-row > span") ?? []).map((span) => span.className);
    const answered = { provider: "ollama", model: "qwen" };
    const states: Array<{ props: Parameters<typeof renderScanStrip>[0] }> = [
      { props: { running: true, chunks: [chunk(0, "done", answered), chunk(1, "running", { position: 2 })], onStop: vi.fn(), onRetryChunk: vi.fn() } },
      { props: { running: false, chunks: [chunk(0, "done", answered)], onStop: vi.fn(), onRetryChunk: vi.fn() } },
      { props: { running: false, failed: true, chunks: [chunk(0, "failed", { ...answered, failedCode: "relay_timeout" })], onStop: vi.fn(), onRetryChunk: vi.fn() } },
    ];
    for (const { props } of states) {
      root.replaceChildren(renderScanStrip(props));
      expect(shape(root.querySelector(".scan-strip")), props.running ? "running" : "done or failed").toEqual([
        "scan-strip-state",
        "scan-strip-chunk",
        "scan-strip-model",
      ]);
    }
  });

  it("a running scan with a known chunk shows a determinate bar at the done share", () => {
    root.append(renderScanStrip({ running: true, chunks: [chunk(0, "done", { total: 2 }), chunk(1, "running", { total: 2 })], onStop: vi.fn(), onRetryChunk: vi.fn() }));
    const bar = root.querySelector(".scan-strip .scan-progress");
    expect(bar?.tagName.toLowerCase()).toBe("wa-progress-bar");
    expect(bar?.getAttribute("value")).toBe("50");
  });

  it("a skipped-only scan with event total 3 shows 0 of 3 done and a bar at 0, since the scan planned 3 chunks", () => {
    root.append(renderScanStrip({ running: true, chunks: [chunk(0, "skipped", { total: 3 })], onStop: vi.fn(), onRetryChunk: vi.fn() }));
    expect(root.querySelector(".scan-strip-chunk")?.textContent).toBe("0 of 3 done");
    expect(root.querySelector(".scan-strip .scan-progress")?.getAttribute("value")).toBe("0");
  });

  it("a scan with event total 0 and only a skipped chunk shows no bar and no progress text", () => {
    root.append(renderScanStrip({ running: true, chunks: [chunk(0, "skipped", { total: 0 })], onStop: vi.fn(), onRetryChunk: vi.fn() }));
    expect(root.querySelector(".scan-progress")).toBeNull();
    expect(root.querySelector(".scan-strip-chunk")).toBeNull();
  });

  it("a whole failure shows one Retry and no failed-chunk rows, and Open Settings calls onOpenSettings", () => {
    const onRetryScan = vi.fn();
    const onOpenSettings = vi.fn();
    root.append(
      renderScanStrip({
        running: false,
        failed: true,
        chunks: [chunk(0, "failed", { failedCode: "no_engine" })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
        onRetryScan,
        onRetryFailed: vi.fn(),
        errorText: "No model available.",
        errorAction: "settings",
        onOpenSettings,
      }),
    );
    expect(root.querySelectorAll(".scan-retry-scan")).toHaveLength(1);
    expect(root.querySelector(".scan-retry-failed")).toBeNull();
    expect(root.querySelector("li.scan-failed-chunk")).toBeNull();
    const error = root.querySelector(".banner.err");
    expect(error?.querySelector(".scan-error-label")?.textContent).toBe(SCAN_STATUS_COPY.errorLabel);
    const open = error?.querySelector<HTMLButtonElement>("button.scan-open-settings");
    expect(open).not.toBeNull();
    open!.click();
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("a partial failure shows Retry failed chunks and no whole-scan Retry", () => {
    root.append(
      renderScanStrip({
        running: false,
        failed: true,
        chunks: [chunk(0, "done"), chunk(1, "failed", { failedCode: "no_engine" })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
        onRetryScan: vi.fn(),
        onRetryFailed: vi.fn(),
        errorText: "One chunk failed.",
      }),
    );
    expect(root.querySelector(".scan-retry-scan")).toBeNull();
    expect(root.querySelector(".scan-retry-failed")).not.toBeNull();
  });
});

describe("scan strip after a scan the panel missed or that was aborted", () => {
  const session = { baseUrl: "http://localhost:8000" };

  it("a scan aborted after its first waiting event does not block the next scan's strip", () => {
    const state: PanelState = { session, rows: [], status: { kind: "idle" } };
    applyScanProgress(state, { type: "scan:progress", chunkId: 0, state: "waiting", index: 0, position: 1, total: 2 });
    applyScanProgress(state, { type: "scan:progress", chunkId: 9, state: "waiting", index: 9, position: 2, total: 2 });
    // The scan is aborted here: chunks 0 and 9 stay waiting and no further event comes.
    applyScanProgress(state, { type: "scan:progress", chunkId: 5, state: "waiting", index: 5, position: 1, total: 2 });
    expect(state.scan?.running).toBe(true);
    expect(state.scan?.chunks.map((chunk) => chunk.chunkId)).toEqual([5]);
  });

  it("a planning burst of three waiting events keeps all three chunks in the strip", () => {
    const state: PanelState = { session, rows: [], status: { kind: "idle" } };
    applyScanProgress(state, { type: "scan:progress", chunkId: 0, state: "waiting", index: 0, position: 1, total: 3 });
    applyScanProgress(state, { type: "scan:progress", chunkId: 5, state: "waiting", index: 5, position: 2, total: 3 });
    applyScanProgress(state, { type: "scan:progress", chunkId: 9, state: "waiting", index: 9, position: 3, total: 3 });
    expect(state.scan?.running).toBe(true);
    expect(state.scan?.chunks.map((chunk) => chunk.chunkId).sort((a, b) => a - b)).toEqual([0, 5, 9]);
  });

  it("a result that lands after missed events counts every chunk of the scan, not the page blocks", async () => {
    const state: PanelState = { session, rows: [], status: { kind: "idle" } };
    const result = {
      areaId: 1,
      topicId: 2,
      area: "Area",
      topic: "Topic",
      blocks: [],
      chunks: [
        { chunkId: 0, state: "done" },
        { chunkId: 1, state: "skipped", reason: "not picked" },
        { chunkId: 5, state: "done" },
        { chunkId: 9, state: "done" },
      ],
    } as unknown as ConceptScanResult;
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async () => {
            // The panel sees only chunk 9 of the scan before its reply lands.
            applyScanProgress(state, { type: "scan:progress", chunkId: 9, state: "running", index: 9, position: 3, total: 3 });
            return { ok: true as const, data: result };
          },
        },
      },
      state,
      draw: () => {},
    });
    await scan.onScan();
    const chunks = state.scan?.chunks ?? [];
    expect(chunks.map((chunk) => chunk.total)).toEqual([3, 3, 3, 3]);
    expect(chunks.filter((chunk) => chunk.state !== "skipped").map((chunk) => chunk.position)).toEqual([1, 2, 3]);
    expect(chunks.find((chunk) => chunk.chunkId === 1)?.position).toBeUndefined();
  });
});
