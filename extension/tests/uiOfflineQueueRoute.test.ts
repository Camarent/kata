import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PanelMessage } from "../src/messages";
import type { QueuedMark } from "../src/offlineQueue";
import type { PanelState } from "../src/sidepanel";
import { renderPanel } from "../src/sidepanel";
import type { PanelChromeLike } from "../src/sidepanelBoot";
import type { ExamModeWiring } from "../src/sidepanelExamMode";
import { buildPanelHandlers, panelSend } from "../src/sidepanelHandlers";
import type { StorageArea, TokenStore } from "../src/tokenStore";
import type { PanelHandlers } from "../src/types";
import type { QueuedMarkView } from "../src/ui/panel/offlineQueue";
import { TEXT_OFFLINE_QUEUE } from "../src/ui/strings";

const session = { baseUrl: "http://localhost:8000", token: "t" };
const QUEUE_KEY = "kata.markQueue";
const [, , NOT_SYNCED, SYNCED] = TEXT_OFFLINE_QUEUE;

const twoMarks: QueuedMark[] = [
  { kind: "topic", id: 4, state: "known" },
  { kind: "concept", id: 9, state: "known" },
];

/** A storage area holding the given stored queue; the offline queue reads and writes only this key. */
function storageWith(marks: QueuedMark[]): StorageArea {
  const data: Record<string, unknown> = { [QUEUE_KEY]: marks };
  const area = {
    get: vi.fn(async () => data),
    set: vi.fn(async (items: Record<string, unknown>) => {
      Object.assign(data, items);
    }),
    remove: vi.fn(async () => {}),
  };
  return area as unknown as StorageArea;
}

/** Panel handlers built the way bootPanel builds them, over a fake storage area and runtime. */
function handlersFor(state: PanelState, draw: () => void, local: StorageArea): PanelHandlers {
  const api = {
    runtime: { sendMessage: vi.fn() },
    storage: { local },
  } as unknown as PanelChromeLike;
  return buildPanelHandlers({
    api,
    state,
    tokens: {} as unknown as TokenStore,
    draw,
    send: <T>(message: PanelMessage) => panelSend<T>(api, message),
    examMode: { handlers: {}, loadExamMode: () => Promise.resolve(), endInFlight: () => false } as unknown as ExamModeWiring,
  });
}

/** Lets Preact mount the screens it draws on a later tick before the DOM is read. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("offline queue route", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("opens the queue with the stored marks and draws the queue section", async () => {
    const state: PanelState = {
      session,
      rows: [],
      status: { kind: "idle" },
      tab: "scan",
      link: { serverUp: false, unsynced: 2 },
    };
    const draw = vi.fn();
    const handlers = handlersFor(state, draw, storageWith(twoMarks));

    await handlers.onShowQueue?.();
    renderPanel(root, state, handlers);
    await settle();

    expect(state.queue).toHaveLength(2);
    expect(draw).toHaveBeenCalled();
    expect(root.querySelector(".offline-queue")).not.toBeNull();
    expect(root.querySelectorAll(".queued-mark")).toHaveLength(2);
  });

  it("draws one QueuedMarkView row per mark with its label, state, time and synced badge", async () => {
    const queue: QueuedMarkView[] = [
      { label: "Alpha", state: "known", time: "12:00", synced: false },
      { label: "Beta", state: "learning", time: "12:01", synced: true },
    ];
    const state: PanelState = {
      session,
      rows: [],
      status: { kind: "idle" },
      tab: "scan",
      link: { serverUp: false, unsynced: 2 },
      queue,
    };
    const handlers = handlersFor(state, vi.fn(), storageWith([]));

    renderPanel(root, state, handlers);
    await settle();

    const rows = [...root.querySelectorAll(".queued-mark")];
    expect(rows).toHaveLength(2);
    expect(rows[0]?.querySelector(".label")?.textContent).toBe("Alpha");
    expect(rows[0]?.querySelector(".state")?.textContent).toBe("known");
    expect(rows[0]?.querySelector(".time")?.textContent).toBe("12:00");
    expect(rows[0]?.querySelector(".badge")?.textContent).toBe(NOT_SYNCED);
    expect(rows[1]?.querySelector(".label")?.textContent).toBe("Beta");
    expect(rows[1]?.querySelector(".state")?.textContent).toBe("learning");
    expect(rows[1]?.querySelector(".badge")?.textContent).toBe(SYNCED);
  });

  it("Back clears the queue and the draw returns to the connection detail", async () => {
    const state: PanelState = {
      session,
      rows: [],
      status: { kind: "idle" },
      tab: "scan",
      link: { serverUp: false, unsynced: 2 },
      queue: [],
    };
    const handlers = handlersFor(state, vi.fn(), storageWith(twoMarks));

    handlers.onCloseQueue?.();
    renderPanel(root, state, handlers);
    await settle();

    expect(state.queue).toBeNull();
    expect(root.querySelector(".offline-queue")).toBeNull();
    expect(root.querySelector(".conn-detail")).not.toBeNull();
  });

  it("draws the show-queue button on the connection detail while the link is down", async () => {
    const state: PanelState = {
      session,
      rows: [],
      status: { kind: "idle" },
      tab: "scan",
      link: { serverUp: false, unsynced: 2 },
    };
    const handlers = handlersFor(state, vi.fn(), storageWith(twoMarks));

    renderPanel(root, state, handlers);
    await settle();

    expect(root.querySelector(".show-queue")).not.toBeNull();
  });
});
