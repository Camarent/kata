import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPanel, type PanelHandlers, type PanelState } from "../src/sidepanel";
import { applyScanProgress } from "../src/sidepanelScan";
import { renderScanStrip, type ScanStripChunk } from "../src/ui/panel/scanStrip";
import { PIN_TEXT } from "../src/ui/strings";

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
    onDeleteCourse: vi.fn(async () => {}),
    onCreateCourse: vi.fn(async () => {}),
    onRegenerateCourse: vi.fn(async () => {}),
    onModelhost: vi.fn(async () => ({ ok: true, text: "done" })),
    ...overrides,
  };
}

/** One chunk's progress with the given fields; index and total default to the chunk's place. */
function chunk(id: number, state: ScanStripChunk["state"], extra: Partial<ScanStripChunk> = {}): ScanStripChunk {
  return { chunkId: id, state, index: id, total: 3, ...extra };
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
          chunk(0, "done", { provider: "ollama", model: "qwen" }),
          chunk(1, "running", { index: 1, total: 3 }),
        ],
        onStop,
        onRetryChunk: vi.fn(),
      }),
    );
    const strips = root.querySelectorAll(".scan-strip");
    expect(strips).toHaveLength(1);
    const strip = strips[0];
    expect(strip.querySelector(".scan-strip-state")?.textContent).toBe(PIN_TEXT.scanning);
    expect(strip.querySelector(".scan-strip-chunk")?.textContent).toBe(`${PIN_TEXT.chunk} 2 ${PIN_TEXT.of} 3`);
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
        chunks: [chunk(0, "done", { provider: "ollama", model: "qwen", index: 0, total: 1 })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
      }),
    );
    expect(root.querySelector(".scan-strip-state")?.textContent).toBe(PIN_TEXT.done);
    expect(root.querySelector(".scan-strip button")).toBeNull();
  });

  it("after Stop it shows the stopped state, and the done chunk stays", () => {
    root.append(
      renderScanStrip({
        running: false,
        stopped: true,
        chunks: [chunk(0, "done", { provider: "ollama", model: "qwen", index: 0, total: 3 })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
      }),
    );
    expect(root.querySelector(".scan-strip-state")?.textContent).toBe(PIN_TEXT.stopped);
    expect(root.querySelector(".scan-strip-chunk")?.textContent).toBe("chunk 1 of 3");
  });

  it("one row per failed chunk only, with its reason and a Retry button that re-runs that chunk", () => {
    const onRetryChunk = vi.fn();
    root.append(
      renderScanStrip({
        running: true,
        chunks: [chunk(0, "waiting"), chunk(1, "running"), chunk(2, "done"), chunk(3, "failed", { failedReason: "timed out", index: 3, total: 4 })],
        onStop: vi.fn(),
        onRetryChunk,
      }),
    );
    const rows = [...root.querySelectorAll("li.scan-failed-chunk")];
    expect(rows).toHaveLength(1);
    expect(rows[0].querySelector(".scan-failed-reason")?.textContent).toBe("timed out");
    const retry = rows[0].querySelector<HTMLButtonElement>("button.scan-retry");
    expect(retry).not.toBeNull();
    retry!.click();
    expect(onRetryChunk).toHaveBeenCalledTimes(1);
    expect(onRetryChunk).toHaveBeenCalledWith(3);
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

  it("two progress messages while the scan runs update the strip above the results", () => {
    const state: PanelState = { session, rows: [], status: { kind: "scanning" }, scan: { running: true, chunks: [] } };
    applyScanProgress(state, { type: "scan:progress", chunkId: 0, state: "running", index: 0, total: 2 });
    applyScanProgress(state, {
      type: "scan:progress",
      chunkId: 1,
      state: "done",
      index: 1,
      total: 2,
      provider: "ollama",
      model: "qwen",
    });
    renderPanel(root, state, handlers());
    const strip = root.querySelector(".scan-strip");
    expect(strip).not.toBeNull();
    expect(strip!.querySelector(".scan-strip-chunk")?.textContent).toBe(`${PIN_TEXT.chunk} 2 ${PIN_TEXT.of} 2`);
    expect(strip!.querySelector(".scan-strip-state")?.textContent).toBe(PIN_TEXT.scanning);
    // The strip sits above the results screen.
    const screen = root.querySelector("section.scan-results");
    expect(screen).not.toBeNull();
    expect(strip!.compareDocumentPosition(screen) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a progress message re-sent for one chunk replaces its state instead of adding a row", () => {
    const state: PanelState = { session, rows: [], status: { kind: "scanning" }, scan: { running: true, chunks: [] } };
    applyScanProgress(state, { type: "scan:progress", chunkId: 0, state: "running", index: 0, total: 1 });
    applyScanProgress(state, { type: "scan:progress", chunkId: 0, state: "failed", index: 0, total: 1, failedReason: "timed out" });
    renderPanel(root, state, handlers());
    expect(root.querySelectorAll(".scan-strip")).toHaveLength(1);
    expect(root.querySelectorAll("li.scan-failed-chunk")).toHaveLength(1);
    expect(root.querySelector(".scan-failed-reason")?.textContent).toBe("timed out");
  });

  it("progress from a scan the panel did not start still drives the strip until the scan ends", () => {
    const state: PanelState = { session, rows: [], status: { kind: "idle" } };
    applyScanProgress(state, { type: "scan:progress", chunkId: 0, state: "waiting", index: 0, total: 2 });
    applyScanProgress(state, { type: "scan:progress", chunkId: 1, state: "waiting", index: 1, total: 2 });
    applyScanProgress(state, { type: "scan:progress", chunkId: 0, state: "done", index: 0, total: 2, provider: "ollama", model: "qwen" });
    applyScanProgress(state, { type: "scan:progress", chunkId: 1, state: "running", index: 1, total: 2 });
    expect(state.scan?.running).toBe(true);
    renderPanel(root, state, handlers());
    const strip = root.querySelector(".scan-strip");
    expect(strip).not.toBeNull();
    expect(strip!.querySelector(".scan-strip-chunk")?.textContent).toBe(`${PIN_TEXT.chunk} 2 ${PIN_TEXT.of} 2`);
    expect(strip!.querySelector(".scan-strip-model")?.textContent).toContain("ollama");
    expect(strip!.querySelector(".scan-strip-state")?.textContent).toBe(PIN_TEXT.scanning);
    // The scan ends once every chunk is final; a stale event after that changes nothing.
    applyScanProgress(state, { type: "scan:progress", chunkId: 1, state: "done", index: 1, total: 2 });
    expect(state.scan?.running).toBe(false);
    applyScanProgress(state, { type: "scan:progress", chunkId: 1, state: "running", index: 1, total: 2 });
    expect(state.scan?.chunks.find((chunk) => chunk.chunkId === 1)?.state).toBe("done");
  });

  it("rows of a finished chunk show while the scan still runs", () => {
    const state: PanelState = { session, rows: [], status: { kind: "scanning" }, scan: { running: true, chunks: [] } };
    applyScanProgress(state, { type: "scan:progress", chunkId: 0, state: "running", index: 0, total: 2 });
    applyScanProgress(state, {
      type: "scan:progress",
      chunkId: 0,
      state: "done",
      index: 0,
      total: 2,
      target: { topicId: 7, area: "math", topic: "Algebra" },
      blocks: [{ blockId: "b1", concepts: [{ name: "x", state: "new" }] }] as never,
    });
    renderPanel(root, state, handlers());
    expect(root.querySelectorAll("section.scan-results ul.rows li")).toHaveLength(1);
    expect(root.querySelector(".scan-strip-state")?.textContent).toBe(PIN_TEXT.scanning);
    applyScanProgress(state, { type: "scan:progress", chunkId: 1, state: "done", index: 1, total: 2, target: { topicId: 7, area: "math", topic: "Algebra" }, blocks: [{ blockId: "b2", concepts: [] }] as never });
    renderPanel(root, state, handlers());
    expect(root.querySelectorAll("section.scan-results ul.rows li")).toHaveLength(2);
  });
});
