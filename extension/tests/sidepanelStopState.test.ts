import { describe, expect, it, vi } from "vitest";
import type { PanelState } from "../src/sidepanelState";
import { applyScanProgress, scanHandlers } from "../src/sidepanelScan";
import { renderScanTab } from "../src/sidepanelViews";
import type { PanelReply } from "../src/messages";
import type { PanelHandlers } from "../src/types";

/**
 * Stop moves the scan straight to the Stopped state: no interim Stopping state, and the stopped
 * state survives every later redraw, tab change and late progress event of the cancelled scan.
 */

const session = { baseUrl: "http://localhost:8000", token: "t" };

/** A scan in flight with one chunk done and one still waiting; the cancel reply never lands here. */
function scanningState(): PanelState {
  return {
    session,
    status: { kind: "scanning" },
    scan: {
      running: true,
      chunks: [
        { chunkId: 0, state: "done", position: 1, total: 2 },
        { chunkId: 1, state: "waiting", position: 2, total: 2 },
      ],
    },
  };
}

/** The strip's state word as the Scan tab draws it now. */
function stripStateOf(
  state: PanelState,
  handlers: PanelHandlers,
): string | null | undefined {
  return renderScanTab(state, handlers).querySelector(".scan-strip-state")
    ?.textContent;
}

describe("a stopped scan is not an error", () => {
  it("a scan Stop cancels ends Stopped, with no error text and no Failed jobs line", async () => {
    // Arrange: a scan the panel started; its scan reply is held until the cancel answers it.
    const state: PanelState = { session, status: { kind: "idle" } };
    let answerScan: (reply: PanelReply) => void = () => undefined;
    const scanReply = new Promise<PanelReply>((resolve) => {
      answerScan = resolve;
    });
    const handlers = scanHandlers({
      api: {
        runtime: {
          sendMessage: async (message) =>
            message.type === "panel:scanConcepts"
              ? scanReply
              : { ok: true as const },
        },
      },
      state,
      draw: () => {},
    }) as unknown as PanelHandlers;
    const running = handlers.onScan();
    // Act: Stop, then the cancelled scan's reply lands.
    handlers.onScanStop?.();
    answerScan({
      ok: true,
      data: { error: "scan cancelled" },
      cancelled: true,
    });
    await running;
    // Assert: Stopped, idle, and no error or failed job.
    expect(state.status).toEqual({ kind: "idle" });
    expect(state.scan?.stopped).toBe(true);
    expect(state.lastJob).toBeFalsy();
    expect(stripStateOf(state, handlers)).toBe("Stopped");
  });
});

describe("Stop scan state persists across menu changes", () => {
  it("Stop reads Stopped at once and stays Stopped through tab switches and late progress", () => {
    // Arrange: a scan in flight and its scan handlers; the cancel message never answers in this test.
    const state = scanningState();
    const sendMessage = vi.fn(() => new Promise<never>(() => undefined));
    const handlers = scanHandlers({
      api: { runtime: { sendMessage } },
      state,
      draw: () => {},
    }) as unknown as PanelHandlers;
    // Act: press Stop.
    handlers.onScanStop?.();
    // Assert: one step to Stopped, no interim Stopping or Scanning word.
    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:scanCancel" });
    expect(state.scan?.running).toBe(false);
    expect(stripStateOf(state, handlers)).toBe("Stopped");
    // Act: re-render the strip three times (real tab switching is covered by the browser test), each round with a late progress event of the cancelled scan.
    for (let round = 0; round < 3; round += 1) {
      applyScanProgress(state, {
        type: "scan:progress",
        chunkId: 1,
        state: "running",
        index: 1,
        total: 2,
      });
      // Assert after each round: still Stopped, never Stopping or Scanning.
      expect(stripStateOf(state, handlers)).toBe("Stopped");
      expect(state.scan?.stopped).toBe(true);
      expect(state.scan?.running).toBe(false);
    }
  });

  it("a late waiting event after the cancel reply does not restart a strip over the stopped scan", () => {
    // Arrange: the scan was stopped and its cancel reply landed (the status is idle again).
    const state = scanningState();
    const handlers = scanHandlers({
      api: {
        runtime: {
          sendMessage: vi.fn(() => new Promise<never>(() => undefined)),
        },
      },
      state,
      draw: () => {},
    }) as unknown as PanelHandlers;
    handlers.onScanStop?.();
    state.status = { kind: "idle" };
    // Act: a waiting event of the same scan arrives late.
    applyScanProgress(state, {
      type: "scan:progress",
      chunkId: 1,
      state: "waiting",
      index: 1,
      total: 2,
    });
    // Assert: the strip still reads Stopped and the chunk list is untouched.
    expect(stripStateOf(state, handlers)).toBe("Stopped");
    expect(state.scan?.running).toBe(false);
    expect(state.scan?.chunks.find((chunk) => chunk.chunkId === 1)?.state).toBe(
      "waiting",
    );
  });

  it("a waiting event of a new scan run (another scan id) opens a Scanning strip after Stop", () => {
    // Arrange: a scan run with id A is stopped; its cancel reply landed and the status is idle again.
    const state = scanningState();
    if (state.scan !== undefined) state.scan.scanId = "scan-a";
    const handlers = scanHandlers({
      api: {
        runtime: {
          sendMessage: vi.fn(() => new Promise<never>(() => undefined)),
        },
      },
      state,
      draw: () => {},
    }) as unknown as PanelHandlers;
    handlers.onScanStop?.();
    state.status = { kind: "idle" };
    // Act: a new scan run (id B) starts from the floating menu and its first chunk waits.
    applyScanProgress(state, {
      type: "scan:progress",
      scanId: "scan-b",
      chunkId: 0,
      state: "waiting",
      index: 0,
      total: 2,
    });
    // Assert: the strip reads Scanning and carries the new run's id; the stopped strip is gone.
    expect(stripStateOf(state, handlers)).toBe("Scanning");
    expect(state.scan?.running).toBe(true);
    expect(state.scan?.stopped).toBeUndefined();
    expect(state.scan?.scanId).toBe("scan-b");
  });

  it("Stop before any event, then a waiting event of a new run (scan id B), opens a Scanning strip", () => {
    // Arrange: the strip has no scan id yet (Stop came before its first event); the cancel reply landed.
    const state = scanningState();
    const handlers = scanHandlers({
      api: {
        runtime: {
          sendMessage: vi.fn(() => new Promise<never>(() => undefined)),
        },
      },
      state,
      draw: () => {},
    }) as unknown as PanelHandlers;
    handlers.onScanStop?.();
    state.status = { kind: "idle" };
    // Act: a new scan run (id B) starts from the floating menu and its first chunk waits.
    applyScanProgress(state, {
      type: "scan:progress",
      scanId: "scan-b",
      chunkId: 0,
      state: "waiting",
      index: 0,
      total: 2,
    });
    // Assert: the new run's strip reads Scanning and carries id B; the stopped strip does not hold it.
    expect(stripStateOf(state, handlers)).toBe("Scanning");
    expect(state.scan?.running).toBe(true);
    expect(state.scan?.stopped).toBeUndefined();
    expect(state.scan?.scanId).toBe("scan-b");
  });

  it("the cancel reply names the stopped run: its late waiting event stays Stopped, a new run's opens Scanning", async () => {
    // Arrange: Stop came before any event; the cancel reply names the stopped run (scan id A).
    const state = scanningState();
    const sendMessage = vi.fn(async (): Promise<PanelReply> => ({
      ok: true,
      data: { scanIds: ["scan-a"] },
    }));
    const handlers = scanHandlers({
      api: { runtime: { sendMessage } },
      state,
      draw: () => {},
    }) as unknown as PanelHandlers;
    handlers.onScanStop?.();
    await vi.waitFor(() => expect(state.scan?.scanId).toBe("scan-a"));
    state.status = { kind: "idle" };
    // Act: a late waiting event of run A arrives: still held.
    applyScanProgress(state, {
      type: "scan:progress",
      scanId: "scan-a",
      chunkId: 1,
      state: "waiting",
      index: 1,
      total: 2,
    });
    expect(stripStateOf(state, handlers)).toBe("Stopped");
    expect(state.scan?.running).toBe(false);
    // Act: a new run (id B) starts and its first chunk waits.
    applyScanProgress(state, {
      type: "scan:progress",
      scanId: "scan-b",
      chunkId: 0,
      state: "waiting",
      index: 0,
      total: 2,
    });
    // Assert: the new run's strip reads Scanning and carries id B.
    expect(stripStateOf(state, handlers)).toBe("Scanning");
    expect(state.scan?.scanId).toBe("scan-b");
  });

  it("a waiting event of the stopped run that beats the cancel reply stays Stopped once the reply names its id", async () => {
    // Arrange: Stop came before any event; the cancel reply is still in flight.
    const state = scanningState();
    let answerCancel: (reply: PanelReply) => void = () => undefined;
    const sendMessage = vi.fn(
      () =>
        new Promise<PanelReply>((resolve) => {
          answerCancel = resolve;
        }),
    );
    const handlers = scanHandlers({
      api: { runtime: { sendMessage } },
      state,
      draw: () => {},
    }) as unknown as PanelHandlers;
    handlers.onScanStop?.();
    state.status = { kind: "idle" };
    // Act: a waiting event of run A beats the reply and opens a strip; then the reply names run A.
    applyScanProgress(state, {
      type: "scan:progress",
      scanId: "scan-a",
      chunkId: 1,
      state: "waiting",
      index: 1,
      total: 2,
    });
    answerCancel({ ok: true, data: { scanIds: ["scan-a"] } });
    await vi.waitFor(() => expect(state.scan?.stopped).toBe(true));
    // Assert: the strip reads Stopped, and a later event of run A stays held.
    expect(stripStateOf(state, handlers)).toBe("Stopped");
    expect(state.scan?.running).toBe(false);
    applyScanProgress(state, {
      type: "scan:progress",
      scanId: "scan-a",
      chunkId: 1,
      state: "running",
      index: 1,
      total: 2,
    });
    expect(stripStateOf(state, handlers)).toBe("Stopped");
  });

  it("a cancel reply naming only run A leaves a waiting run B strip Scanning", async () => {
    // Arrange: Stop came before any event; run B's waiting event beats the reply, which names only run A.
    const state = scanningState();
    let answerCancel: (reply: PanelReply) => void = () => undefined;
    const sendMessage = vi.fn(
      () =>
        new Promise<PanelReply>((resolve) => {
          answerCancel = resolve;
        }),
    );
    const handlers = scanHandlers({
      api: { runtime: { sendMessage } },
      state,
      draw: () => {},
    }) as unknown as PanelHandlers;
    handlers.onScanStop?.();
    state.status = { kind: "idle" };
    applyScanProgress(state, {
      type: "scan:progress",
      scanId: "scan-b",
      chunkId: 0,
      state: "waiting",
      index: 0,
      total: 2,
    });
    // Act: the reply lands and names run A only.
    answerCancel({ ok: true, data: { scanIds: ["scan-a"] } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Assert: run B's strip stays Scanning and is not stopped.
    expect(stripStateOf(state, handlers)).toBe("Scanning");
    expect(state.scan?.running).toBe(true);
    expect(state.scan?.stopped).toBeUndefined();
    expect(state.scan?.scanId).toBe("scan-b");
  });

  it("a stop whose reply names two runs holds the late events of both and opens a strip for a third", async () => {
    // Arrange: Stop came before any event; the cancel reply names two cancelled runs (A and C).
    const state = scanningState();
    const sendMessage = vi.fn(async (): Promise<PanelReply> => ({
      ok: true,
      data: { scanIds: ["scan-a", "scan-c"] },
    }));
    const handlers = scanHandlers({
      api: { runtime: { sendMessage } },
      state,
      draw: () => {},
    }) as unknown as PanelHandlers;
    handlers.onScanStop?.();
    await vi.waitFor(() =>
      expect(state.scan?.cancelledScanIds).toEqual(["scan-a", "scan-c"]),
    );
    state.status = { kind: "idle" };
    // Act: late waiting events of runs A and C arrive: both stay held.
    applyScanProgress(state, {
      type: "scan:progress",
      scanId: "scan-c",
      chunkId: 1,
      state: "waiting",
      index: 1,
      total: 2,
    });
    applyScanProgress(state, {
      type: "scan:progress",
      scanId: "scan-a",
      chunkId: 1,
      state: "waiting",
      index: 1,
      total: 2,
    });
    expect(stripStateOf(state, handlers)).toBe("Stopped");
    // Act: a run with id B (not cancelled) starts.
    applyScanProgress(state, {
      type: "scan:progress",
      scanId: "scan-b",
      chunkId: 0,
      state: "waiting",
      index: 0,
      total: 2,
    });
    // Assert: the new run's strip reads Scanning and carries id B.
    expect(stripStateOf(state, handlers)).toBe("Scanning");
    expect(state.scan?.scanId).toBe("scan-b");
  });
});
