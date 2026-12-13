import { afterEach, describe, expect, it, vi } from "vitest";
import { applyHighlights, clearHighlights, type HighlightResult } from "../src/highlight";
import { createOverlayHost } from "../src/overlayHost";
import type { RuntimeLike } from "../src/messages";
import type { ScanConceptItem } from "../src/coreClientTypes";
import { BLOCK_ATTR } from "../src/scanner";
import { QUIZ_PIN_MIN_NEW_CONCEPTS, renderQuizPin } from "../src/ui/overlay/quizPin";
import { TEXT_INLINE_QUIZ_PIN } from "../src/ui/strings";
import { queryDeep } from "./helpers/shadow";

/** First match of `selector` in the page or any shadow root; null when none. */
function deep(selector: string): HTMLElement | null {
  return queryDeep(document, selector) as HTMLElement | null;
}

function item(over: Partial<ScanConceptItem> = {}): ScanConceptItem {
  return {
    word: "SYN",
    conceptId: 7,
    label: "SYN",
    definition: "first step of the TCP handshake",
    state: "new",
    candidates: [],
    ...over,
  };
}

/** `count` new concepts with distinct ids, as one section's scan result. */
function newConcepts(count: number): ScanConceptItem[] {
  return Array.from({ length: count }, (_, index) => item({ conceptId: index + 1, word: `W${index}` }));
}

/** One page block b1 with text, and the highlight result of its section (topic 3). */
function pageSection(concepts: ScanConceptItem[]): HighlightResult {
  document.body.innerHTML = `<p ${BLOCK_ATTR}="b1">SYN then ACK</p>`;
  const result: HighlightResult = {
    blockId: "b1",
    topic: { id: 3, category: "net", label: "tcp" },
    known: false,
    concepts,
  };
  applyHighlights(document, [result]);
  return result;
}

function runtimeFake(): RuntimeLike {
  return {
    onMessage: { addListener: vi.fn() },
    sendMessage: vi.fn(async () => ({ ok: true })),
  };
}

const start = () => ({ onStart: vi.fn() });

afterEach(() => {
  clearHighlights(document);
  document.body.innerHTML = "";
});

describe("quiz pin threshold", () => {
  it("raises no pin for one new concept", () => {
    expect(renderQuizPin(document, { newConceptCount: 1, focus: false, offline: false }, start())).toBeNull();
  });

  it("raises the pin at the named minimum of new concepts", () => {
    const card = renderQuizPin(
      document,
      { newConceptCount: QUIZ_PIN_MIN_NEW_CONCEPTS, focus: false, offline: false },
      start(),
    );
    expect(card).not.toBeNull();
  });
});

describe("quiz pin appearance on attach", () => {
  it("shows the pin for a section in view with enough new concepts, with no scroll event", () => {
    const overlay = createOverlayHost(runtimeFake());
    const result = pageSection(newConcepts(QUIZ_PIN_MIN_NEW_CONCEPTS));
    overlay.attach(document, [result]);
    expect(deep(".kata-quiz-pin")).not.toBeNull();
    overlay.clear();
  });

  it("shows the pin again after a rescan of the same section", () => {
    const overlay = createOverlayHost(runtimeFake());
    const result = pageSection(newConcepts(QUIZ_PIN_MIN_NEW_CONCEPTS));
    overlay.attach(document, [result]);
    overlay.attach(document, [result]);
    expect(document.querySelectorAll(".kata-quiz-pin").length).toBeLessThanOrEqual(1);
    expect(deep(".kata-quiz-pin")).not.toBeNull();
    overlay.clear();
  });

  it("keeps the pin hidden for a single new concept on attach", () => {
    const overlay = createOverlayHost(runtimeFake());
    const result = pageSection(newConcepts(1));
    overlay.attach(document, [result]);
    expect(deep(".kata-quiz-pin")).toBeNull();
    overlay.clear();
  });
});

describe("quiz pin count line", () => {
  it("renders the upper-bound wording, not an exact question count", () => {
    const card = renderQuizPin(document, { newConceptCount: 3, focus: false, offline: false }, start());
    expect(card?.querySelector(".quiz-pin-count")?.textContent).toBe("Up to 5 questions");
    expect(card?.querySelector(".quiz-pin-count")?.textContent).toBe(TEXT_INLINE_QUIZ_PIN[1]);
  });
});
