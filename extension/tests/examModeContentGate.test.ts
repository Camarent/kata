import { afterEach, describe, expect, it, vi } from "vitest";
import { handleContentMessage, type ContentGate } from "../src/content";
import { contentGate } from "../src/examModeGate";
import { mountCardHost, type CardRuntime } from "../src/cardHost";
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

describe("exam-mode content gate: joke", () => {
  /** Mounts the card host and clicks its scan button; returns the runtime spy. */
  function scanWithGate(jokeAllowed: boolean): ReturnType<typeof vi.fn> {
    const sendMessage = vi.fn(async (message: unknown) => {
      const type = (message as { type?: string }).type;
      if (type === "panel:nextJoke") return { ok: true, data: { text: "a joke" } };
      return { ok: true, data: null };
    });
    const runtime: CardRuntime = { sendMessage };
    const host = document.createElement("div");
    document.body.append(host);
    const cards = mountCardHost(document, host, runtime, { jokeAllowed: () => jokeAllowed });
    cards.open();
    const scan = host.querySelector<HTMLButtonElement>("button.scan");
    scan?.click();
    return sendMessage;
  }

  it("exam mode on: asks no joke", () => {
    const sendMessage = scanWithGate(false);
    const types = sendMessage.mock.calls.map(([message]) => (message as { type: string }).type);
    expect(types).toContain("panel:scanConcepts");
    expect(types).not.toContain("panel:nextJoke");
  });

  it("exam mode off: asks for a joke", () => {
    const sendMessage = scanWithGate(true);
    const types = sendMessage.mock.calls.map(([message]) => (message as { type: string }).type);
    expect(types).toContain("panel:nextJoke");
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
