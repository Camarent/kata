import { afterEach, describe, expect, it, vi } from "vitest";
import { handleContentMessage, type ContentGate } from "../src/content";
import { contentGate } from "../src/examModeGate";
import { mountCardHost, type CardHostOptions, type CardRuntime } from "../src/cardHost";
import { storedJokeSchedule, type JokeSchedule } from "../src/settingsStore";
import type { StorageArea } from "../src/tokenStore";
import { queryDeep } from "./helpers/shadow";
import type { HighlightResult } from "../src/highlight";
import type { OverlayHost } from "../src/overlayHost";
import { renderQuizPin } from "../src/ui/overlay/quizPin";

/** The content gate of an exam flag that is on (`true`) or off (`false`). */
function gateFor(on: boolean): ContentGate {
  return contentGate({ isOn: () => on });
}

/** One highlight result on block `b1`, with a topic so the highlight is applied. */
function highlightResults(): HighlightResult[] {
  // The topic is only read for null-ness here; the core shape is not needed by this test.
  const topic = { topic_id: 1, topic: "Algebra" } as unknown as HighlightResult["topic"];
  return [{ blockId: "b1", topic, known: false, concepts: [] }];
}

/** An overlay host that records each attach, so the test can see whether the overlay ran. */
function spyOverlay(): OverlayHost & { attach: ReturnType<typeof vi.fn>; clear: ReturnType<typeof vi.fn> } {
  return { attach: vi.fn(), clear: vi.fn() } as unknown as OverlayHost & {
    attach: ReturnType<typeof vi.fn>;
    clear: ReturnType<typeof vi.fn>;
  };
}

function pageWithBlock(): HTMLElement {
  document.body.innerHTML = '<p data-kata-block="b1">Alpha beta gamma</p>';
  return document.querySelector<HTMLElement>('[data-kata-block="b1"]') as HTMLElement;
}

afterEach(() => {
  document.body.innerHTML = "";
  document.head.innerHTML = "";
  vi.restoreAllMocks();
});

describe("exam-mode content gate: highlight", () => {
  it("exam mode on: no highlight marks and no overlay attach", () => {
    const block = pageWithBlock();
    const overlay = spyOverlay();
    handleContentMessage({ type: "highlight", results: highlightResults() }, document, overlay, gateFor(true));
    expect(block.classList.contains("kata-new")).toBe(false);
    expect(document.querySelector(".hl, .kata-new, .kata-known")).toBeNull();
    expect(overlay.attach).not.toHaveBeenCalled();
  });

  it("exam mode off: highlight marks and overlay attach as before", () => {
    const block = pageWithBlock();
    const overlay = spyOverlay();
    handleContentMessage({ type: "highlight", results: highlightResults() }, document, overlay, gateFor(false));
    expect(block.classList.contains("kata-new")).toBe(true);
    expect(overlay.attach).toHaveBeenCalledTimes(1);
  });

  it("the default gate, with no flag wired, allows the highlight", () => {
    const block = pageWithBlock();
    handleContentMessage({ type: "highlight", results: highlightResults() }, document);
    expect(block.classList.contains("kata-new")).toBe(true);
  });
});

/** A joke schedule that is always due: the card asks for a joke on each scan. */
const alwaysDue: JokeSchedule = { isDue: async () => true, markShown: async () => undefined };

/** A storage area over one in-memory map, for the stored joke schedule. */
function storageWith(items: Record<string, unknown>): StorageArea {
  const values = new Map<string, unknown>(Object.entries(items));
  return {
    async get(key) {
      return values.has(key) ? { [key]: values.get(key) } : {};
    },
    async set(changes) {
      for (const [key, value] of Object.entries(changes)) values.set(key, value);
    },
    async remove(key) {
      values.delete(key);
    },
  };
}

/** Mounts the card host with the given joke options and clicks its scan button; returns the runtime spy. */
function scanWith(options: Pick<CardHostOptions, "jokeAllowed" | "jokeSchedule">, pendingScan = false): ReturnType<typeof vi.fn> {
  const sendMessage = vi.fn(async (message: unknown) => {
    const type = (message as { type?: string }).type;
    if (type === "panel:nextJoke") return { ok: true, data: { text: "a joke" } };
    // A scan that never answers keeps the scanning card up, so a joke that arrives still lands on it.
    if (type === "panel:scanConcepts" && pendingScan) return new Promise<never>(() => undefined);
    return { ok: true, data: null };
  });
  const runtime: CardRuntime = { sendMessage };
  const cards = mountCardHost(document, runtime, options);
  cards.open();
  const scan = queryDeep(document, "button.scan") as HTMLButtonElement | null;
  scan?.click();
  return sendMessage;
}

/** The message types the runtime was sent, in order. */
function sentTypes(sendMessage: ReturnType<typeof vi.fn>): string[] {
  return sendMessage.mock.calls.map(([message]) => (message as { type: string }).type);
}

describe("exam-mode content gate: joke", () => {
  it("exam mode on: asks no joke", () => {
    const sendMessage = scanWith({ jokeAllowed: () => false, jokeSchedule: alwaysDue });
    expect(sentTypes(sendMessage)).toContain("panel:scanConcepts");
    expect(sentTypes(sendMessage)).not.toContain("panel:nextJoke");
  });

  it("exam mode off and a joke due: asks for a joke", async () => {
    const sendMessage = scanWith({ jokeAllowed: () => true, jokeSchedule: alwaysDue });
    await vi.waitFor(() => expect(sentTypes(sendMessage)).toContain("panel:nextJoke"));
  });
});

describe("joke schedule: the card asks for a joke only when one is due", () => {
  const NOW = Date.UTC(2026, 0, 1, 12);
  const HOUR = 60 * 60 * 1000;

  /** Scans with the stored joke state; `items` is the settings store contents. */
  function scanStored(items: Record<string, unknown>): { sendMessage: ReturnType<typeof vi.fn>; area: StorageArea } {
    const area = storageWith(items);
    const sendMessage = scanWith({ jokeAllowed: () => true, jokeSchedule: storedJokeSchedule(area, () => NOW) }, true);
    return { sendMessage, area };
  }

  /** Lets the pending storage reads of the card's joke check finish. */
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  it("jokes off: asks for no joke", async () => {
    const { sendMessage } = scanStored({ "kata.jokesEnabled": false });
    await vi.waitFor(() => expect(sentTypes(sendMessage)).toContain("panel:scanConcepts"));
    await settle();
    expect(sentTypes(sendMessage)).not.toContain("panel:nextJoke");
  });

  it("interval not yet passed: asks for no joke", async () => {
    const { sendMessage } = scanStored({ "kata.jokeIntervalHours": 2, "kata.jokeShownAt": NOW - HOUR });
    await vi.waitFor(() => expect(sentTypes(sendMessage)).toContain("panel:scanConcepts"));
    await settle();
    expect(sentTypes(sendMessage)).not.toContain("panel:nextJoke");
  });

  it("interval passed: asks for a joke and records the time it was shown", async () => {
    const { sendMessage, area } = scanStored({ "kata.jokeIntervalHours": 2, "kata.jokeShownAt": NOW - 2 * HOUR });
    await vi.waitFor(() => expect(sentTypes(sendMessage)).toContain("panel:nextJoke"));
    await vi.waitFor(async () => expect(await area.get("kata.jokeShownAt")).toEqual({ "kata.jokeShownAt": NOW }));
  });

  it("no joke shown yet: asks for a joke", async () => {
    const { sendMessage } = scanStored({});
    await vi.waitFor(() => expect(sentTypes(sendMessage)).toContain("panel:nextJoke"));
  });
});

describe("exam-mode content gate: quiz pin", () => {
  const actions = { onStart: vi.fn() };

  it("exam mode on (blocked): renders nothing and starts no mini quiz", () => {
    const card = renderQuizPin(document, { newConceptCount: 3, focus: false, offline: false, blocked: true }, actions);
    expect(card).toBeNull();
    expect(actions.onStart).not.toHaveBeenCalled();
  });

  it("exam mode off: renders the quiz pin as before", () => {
    const card = renderQuizPin(document, { newConceptCount: 3, focus: false, offline: false, blocked: false }, actions);
    expect(card).not.toBeNull();
  });
});
