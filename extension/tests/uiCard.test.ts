import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CardMain,
  type CardMainActions,
  type CardMainState,
  TOP_GAPS_MAX,
} from "../src/ui/card/cardMain";
import type { ConceptScanResult } from "../src/conceptScan";
import { CARD_RULES_CSS } from "../src/ui/cardCss";
import { failureMessage } from "../src/ui/failureMessages";
import {
  CardScan,
  type CardScanActions,
  type CardScanState,
} from "../src/ui/card/cardScan";
import {
  CardSummary,
  type CardSummaryActions,
  type SummaryStatus,
} from "../src/ui/card/cardSummary";
import {
  DEFAULT_FOCUS_HOURS,
  focusEndsAt,
  formatEndsAt,
  isFocusOn,
  FocusConfirm,
  type Clock,
  type FocusActions,
} from "../src/ui/card/focus";
import { JokeCloud } from "../src/ui/card/jokeCloud";
import { TOPIC_LIST_HEADING } from "../src/ui/summaryText";
import { mountCardHost, newConceptLabels } from "../src/cardHost";
import {
  OVERLAY_HOST_ID,
  overlayRoot,
  setOverlayTheme,
} from "../src/ui/overlay/shadowHost";
import { toggleExamMode } from "../src/examModeContent";
import { h, renderCard } from "./helpers/preact";
import { queryDeep } from "./helpers/shadow";
import {
  EXAM_MODE_TEXT,
  PIN_TEXT,
  TEXT_CARD_MAIN,
  TEXT_CARD_SCAN,
  TEXT_CARD_TITLE,
  TEXT_CARD_SUMMARY,
  QUIZ_RUN_TEXT,
  TEXT_FOCUS_CONFIRM,
  TEXT_JOKE_CLOUD,
} from "../src/ui/strings";

const renderCardMain = (
  state: CardMainState,
  actions: CardMainActions,
): HTMLElement => renderCard(h(CardMain, { state, actions }));
const renderCardScan = (
  state: CardScanState,
  actions: CardScanActions,
): HTMLElement => renderCard(h(CardScan, { state, actions }));
const renderCardSummary = (
  status: SummaryStatus,
  actions: CardSummaryActions,
): HTMLElement => renderCard(h(CardSummary, { status, actions }));
const renderFocusConfirm = (
  endsAt: number | null,
  clock: Clock,
  actions: FocusActions,
): HTMLElement => renderCard(h(FocusConfirm, { endsAt, clock, actions }));
const renderJokeCloud = (text: string, onClose: () => void): HTMLElement =>
  renderCard(h(JokeCloud, { text, onClose }));

/** Text of every button in a rendered card, in order. */
const buttonLabels = (card: HTMLElement): (string | null)[] =>
  [...card.querySelectorAll("button")].map((b) => b.textContent);

/** Text of every paragraph in a rendered card, in order. */
const paragraphs = (card: HTMLElement): (string | null)[] =>
  [...card.querySelectorAll("p")].map((p) => p.textContent);

const noopMainActions = {
  onScan: vi.fn(),
  onSummary: vi.fn(),
  onQuiz: vi.fn(),
  onFocus: vi.fn(),
  onAssistant: vi.fn(),
  onExamToggle: vi.fn(),
  onOpenPanel: vi.fn(),
  onCollapse: vi.fn(),
};

describe("floating card, main screen", () => {
  it("before any scan shows the no-scan text and the inventory button labels", () => {
    const card = renderCardMain(
      { counts: null, topGaps: [], serverDown: false, focusOn: false, examOn: false },
      noopMainActions,
    );
    expect(card.querySelector("h3")?.textContent).toBe(TEXT_CARD_MAIN[3]);
    expect(paragraphs(card)).toContain(TEXT_CARD_MAIN[4]);
    expect(buttonLabels(card)).toEqual([
      "×",
      TEXT_CARD_MAIN[5],
      TEXT_CARD_MAIN[6],
      TEXT_CARD_MAIN[7],
      TEXT_CARD_MAIN[8],
      EXAM_MODE_TEXT.pinMenu,
      "Ask kata",
      TEXT_CARD_MAIN[9],
      TEXT_CARD_MAIN[10],
    ]);
    expect(paragraphs(card)).toContain(TEXT_CARD_MAIN[12]);
  });

  it("after a scan lists the New, Learning and Known counts", () => {
    const card = renderCardMain(
      {
        counts: { new: 12, learning: 7, known: 5 },
        topGaps: [],
        serverDown: false,
        focusOn: false,
        examOn: false,
      },
      noopMainActions,
    );
    const tiles = [...card.querySelectorAll(".counts li")].map((li) => [
      li.querySelector("b")?.textContent,
      li.querySelector("span")?.textContent,
    ]);
    expect(tiles).toEqual([
      ["12", TEXT_CARD_MAIN[0]],
      ["7", TEXT_CARD_MAIN[1]],
      ["5", TEXT_CARD_MAIN[2]],
    ]);
    expect(card.querySelectorAll(".count").length).toBe(3);
    expect(card.querySelector(".no-scan")).toBeNull();
  });

  it("the header shows the mascot, the title, the connection dot and a cross that calls onCollapse", () => {
    const onCollapse = vi.fn();
    const card = renderCardMain(
      { counts: null, topGaps: [], serverDown: true, focusOn: false, examOn: false },
      { ...noopMainActions, onCollapse },
    );
    const head = card.querySelector(".card-head");
    expect(head?.querySelector("svg")).not.toBeNull();
    expect(head?.querySelector(".card-title")?.textContent).toBe(TEXT_CARD_TITLE);
    expect(head?.querySelector(".dot.down")).not.toBeNull();
    expect(head?.querySelector(".x")?.getAttribute("aria-label")).toBe(TEXT_CARD_MAIN[10]);
    head?.querySelector<HTMLButtonElement>(".x")?.click();
    expect(onCollapse).toHaveBeenCalledTimes(1);
  });

  it("the header mascot has a fixed small size in the card CSS", () => {
    expect(CARD_RULES_CSS).toMatch(/\.card-head svg \{[^}]*width: 20px;[^}]*height: 20px;/);
  });

  it("lists up to TOP_GAPS_MAX top gaps as text, and no list when there are none", () => {
    const labels = ["Alpha", "Beta", "Gamma", "Delta"];
    const card = renderCardMain(
      { counts: null, topGaps: labels, serverDown: false, focusOn: false, examOn: false },
      noopMainActions,
    );
    const gaps = [...card.querySelectorAll(".top-gaps li")].map((li) => li.textContent);
    expect(gaps).toEqual(labels.slice(0, TOP_GAPS_MAX));
    expect(card.querySelector(".top-gaps b, .top-gaps a, .top-gaps button")).toBeNull();
    const none = renderCardMain(
      { counts: null, topGaps: [], serverDown: false, focusOn: false, examOn: false },
      noopMainActions,
    );
    expect(none.querySelector(".top-gaps")).toBeNull();
  });

  it("the scan button leads the button row, and the note sits above the buttons", () => {
    const card = renderCardMain(
      { counts: null, topGaps: [], serverDown: false, focusOn: false, examOn: false },
      noopMainActions,
    );
    expect(card.querySelector(".btn-row > .btn:first-child")?.classList.contains("scan")).toBe(true);
    expect(card.querySelector(".btn-row > .btn:first-child")?.classList.contains("primary")).toBe(true);
    const note = card.querySelector(".panel-note");
    const row = card.querySelector(".btn-row");
    expect(note && row && note.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("the top gaps of a scan are the new concepts' labels, distinct, in page order", () => {
    const result = {
      blocks: [
        { blockId: "1", concepts: [{ label: "Alpha", state: "new" }, { label: "Beta", state: "known" }] },
        { blockId: "2", skipped: true, concepts: [{ label: "Hidden", state: "new" }] },
        { blockId: "3", concepts: [{ label: "Alpha", state: "new" }, { label: "Gamma", state: "new" }] },
      ],
    } as unknown as ConceptScanResult;
    expect(newConceptLabels(result)).toEqual(["Alpha", "Gamma"]);
  });

  it("server down shows the notice and turns Scan and Quiz off", () => {
    const card = renderCardMain(
      { counts: null, topGaps: [], serverDown: true, focusOn: false, examOn: false },
      noopMainActions,
    );
    expect(paragraphs(card)).toContain(TEXT_CARD_MAIN[11]);
    expect(card.querySelector<HTMLButtonElement>(".scan")?.disabled).toBe(true);
    expect(card.querySelector<HTMLButtonElement>(".quiz")?.disabled).toBe(true);
    expect(card.querySelector<HTMLButtonElement>(".summary")?.disabled).toBe(
      false,
    );
  });

  it("each button calls its own action", () => {
    const actions = {
      onScan: vi.fn(),
      onSummary: vi.fn(),
      onQuiz: vi.fn(),
      onFocus: vi.fn(),
      onAssistant: vi.fn(),
      onExamToggle: vi.fn(),
      onOpenPanel: vi.fn(),
      onCollapse: vi.fn(),
    };
    const card = renderCardMain(
      { counts: null, topGaps: [], serverDown: false, focusOn: true, examOn: false },
      actions,
    );
    card.querySelector<HTMLButtonElement>(".scan")?.click();
    card.querySelector<HTMLButtonElement>(".summary")?.click();
    card.querySelector<HTMLButtonElement>(".quiz")?.click();
    card.querySelector<HTMLButtonElement>(".focus")?.click();
    card.querySelector<HTMLButtonElement>(".assistant")?.click();
    card.querySelector<HTMLButtonElement>(".exam-mode")?.click();
    card.querySelector<HTMLButtonElement>(".open-panel")?.click();
    card.querySelector<HTMLButtonElement>(".x")?.click();
    for (const fn of Object.values(actions))
      expect(fn).toHaveBeenCalledTimes(1);
  });

  it("marks the focus button while focus is on", () => {
    const card = renderCardMain(
      { counts: null, topGaps: [], serverDown: false, focusOn: true, examOn: false },
      noopMainActions,
    );
    expect(card.querySelector(".focus")).not.toBeNull();
    expect(card.querySelector(".focus.on")).not.toBeNull();
    const off = renderCardMain(
      { counts: null, topGaps: [], serverDown: false, focusOn: false, examOn: false },
      noopMainActions,
    );
    expect(off.querySelector(".focus.on")).toBeNull();
  });

  it("the exam mode button carries the pin menu text and marks itself while exam mode is on", () => {
    const off = renderCardMain(
      { counts: null, topGaps: [], serverDown: false, focusOn: false, examOn: false },
      noopMainActions,
    );
    expect(off.querySelector(".exam-mode")?.textContent).toBe(
      EXAM_MODE_TEXT.pinMenu,
    );
    expect(off.querySelector(".exam-mode.on")).toBeNull();
    const on = renderCardMain(
      { counts: null, topGaps: [], serverDown: false, focusOn: false, examOn: true },
      noopMainActions,
    );
    expect(on.querySelector(".exam-mode.on")).not.toBeNull();
  });

  it("the exam mode button calls onExamToggle", () => {
    const onExamToggle = vi.fn();
    const card = renderCardMain(
      { counts: null, topGaps: [], serverDown: false, focusOn: false, examOn: false },
      { ...noopMainActions, onExamToggle },
    );
    card.querySelector<HTMLButtonElement>(".exam-mode")?.click();
    expect(onExamToggle).toHaveBeenCalledTimes(1);
  });
});

describe("floating card, scan screen", () => {
  const actions = {
    onShowInPanel: vi.fn(),
    onScanAgain: vi.fn(),
    onStop: vi.fn(),
    onBack: vi.fn(),
    onCollapse: vi.fn(),
  };

  it("shows the Scan page title in the header and the close mark calls Collapse", () => {
    const onCollapse = vi.fn();
    const card = renderCardScan(
      { status: { kind: "done", counts: { new: 1, learning: 0, known: 0 } }, focusOn: false },
      { ...actions, onCollapse },
    );
    expect(card.querySelector(".card-head .card-title")?.textContent).toBe(TEXT_CARD_SCAN[9]);
    const close = card.querySelector<HTMLButtonElement>(".card-head .x");
    expect(close?.getAttribute("aria-label")).toBe(TEXT_CARD_SCAN[10]);
    close?.click();
    expect(onCollapse).toHaveBeenCalledTimes(1);
  });

  it("while scanning shows the scanning text, Stop and no Scan again", () => {
    const card = renderCardScan(
      { status: { kind: "scanning" }, focusOn: false },
      actions,
    );
    expect(paragraphs(card)).toEqual([TEXT_CARD_SCAN[0]]);
    expect(buttonLabels(card)).toEqual([
      "×",
      TEXT_CARD_SCAN[4],
      PIN_TEXT.stop,
      TEXT_CARD_SCAN[6],
    ]);
  });

  it("Stop calls its action", () => {
    const onStop = vi.fn();
    const card = renderCardScan(
      { status: { kind: "scanning" }, focusOn: false },
      { ...actions, onStop },
    );
    card.querySelector<HTMLButtonElement>(".stop")?.click();
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("scanning with progress shows chunk n of m, then the provider and model line", () => {
    const card = renderCardScan(
      {
        status: {
          kind: "scanning",
          progress: { chunk: 2, total: 5, provider: "ollama", model: "llama3" },
        },
        focusOn: false,
      },
      actions,
    );
    expect(paragraphs(card)).toEqual([
      "Scanning part 2 of 5",
      `${PIN_TEXT.provider}: ollama ${PIN_TEXT.model}: llama3`,
    ]);
  });

  it("scanning with only a provider shows the provider alone", () => {
    const card = renderCardScan(
      {
        status: { kind: "scanning", progress: { provider: "ollama" } },
        focusOn: false,
      },
      actions,
    );
    expect(paragraphs(card)).toEqual([
      TEXT_CARD_SCAN[0],
      `${PIN_TEXT.provider}: ollama`,
    ]);
  });

  it("done shows the found-concepts line with the counts", () => {
    const card = renderCardScan(
      {
        status: { kind: "done", counts: { new: 12, learning: 7, known: 5 } },
        focusOn: false,
      },
      actions,
    );
    expect(paragraphs(card)).toEqual([TEXT_CARD_SCAN[1]]);
    expect(buttonLabels(card)).toEqual([
      "×",
      TEXT_CARD_SCAN[4],
      TEXT_CARD_SCAN[5],
      TEXT_CARD_SCAN[6],
    ]);
  });

  it("done puts total, new, learning and known in the right slots", () => {
    const card = renderCardScan(
      {
        status: { kind: "done", counts: { new: 3, learning: 1, known: 2 } },
        focusOn: false,
      },
      actions,
    );
    expect(paragraphs(card)).toEqual([
      "Found 6 concepts: 3 New, 1 Learning, 2 Known.",
    ]);
  });

  it("empty shows the shared empty strip, error the shared error banner, neither a status line", () => {
    const empty = renderCardScan(
      { status: { kind: "empty" }, focusOn: false },
      actions,
    );
    expect(empty.querySelector(".scan-strip .scan-strip-state")?.textContent).toBe(TEXT_CARD_SCAN[2]);
    expect(empty.querySelector("p.status")).toBeNull();
    const error = renderCardScan(
      { status: { kind: "error" }, focusOn: false },
      actions,
    );
    expect(error.querySelector(".banner.err .scan-error-message")?.textContent).toBe(TEXT_CARD_SCAN[3]);
    expect(error.querySelector("p.status")).toBeNull();
  });

  it("server down shows its notice and turns Scan again off", () => {
    const card = renderCardScan(
      { status: { kind: "serverDown" }, focusOn: false },
      actions,
    );
    expect(paragraphs(card)).toEqual([TEXT_CARD_SCAN[8]]);
    expect(card.querySelector<HTMLButtonElement>(".scan-again")?.disabled).toBe(
      true,
    );
  });

  it("focus on adds the panel-only note", () => {
    const card = renderCardScan(
      { status: { kind: "empty" }, focusOn: true },
      actions,
    );
    expect(card.querySelector(".scan-strip .scan-strip-state")?.textContent).toBe(TEXT_CARD_SCAN[2]);
    expect(paragraphs(card)).toEqual([TEXT_CARD_SCAN[7]]);
  });
});

describe("floating card, summary screen", () => {
  const actions = { onOpenInPanel: vi.fn(), onBack: vi.fn(), onCollapse: vi.fn() };

  it("needs a scan first", () => {
    const card = renderCardSummary({ kind: "needsScan" }, actions);
    expect(card.querySelector("h2")?.textContent).toBe(TEXT_CARD_SUMMARY[0]);
    expect(paragraphs(card)).toEqual([TEXT_CARD_SUMMARY[3]]);
    expect(buttonLabels(card)).toEqual([
      "×",
      TEXT_CARD_SUMMARY[6],
      TEXT_CARD_SUMMARY[7],
    ]);
  });

  it("loading and error show their inventory text", () => {
    expect(paragraphs(renderCardSummary({ kind: "loading" }, actions))).toEqual(
      [TEXT_CARD_SUMMARY[4]],
    );
    expect(paragraphs(renderCardSummary({ kind: "error" }, actions))).toEqual([
      TEXT_CARD_SUMMARY[5],
    ]);
  });

  it("an error with a failure code shows that code's message", () => {
    expect(paragraphs(renderCardSummary({ kind: "error", code: "too_large" }, actions))).toEqual([
      failureMessage("too_large").message,
    ]);
  });

  it("ready shows the page text summary and the topics found", () => {
    const card = renderCardSummary(
      {
        kind: "ready",
        text: "A page about TCP.",
        topics: ["Networking basics", "SYN-ACK"],
      },
      actions,
    );
    const headings = [...card.querySelectorAll("h3")].map((h) => h.textContent);
    expect(headings).toEqual([TEXT_CARD_SUMMARY[1], TOPIC_LIST_HEADING]);
    expect(paragraphs(card)).toEqual(["A page about TCP."]);
    const topics = [...card.querySelectorAll("li")].map((li) => li.textContent);
    expect(topics).toEqual(["Networking basics", "SYN-ACK"]);
  });

  it("ready with no topics shows the page text only, no topics heading or list", () => {
    const card = renderCardSummary({ kind: "ready", text: "A page about TCP.", topics: [] }, actions);
    const headings = [...card.querySelectorAll("h3")].map((h) => h.textContent);
    expect(headings).toEqual([TEXT_CARD_SUMMARY[1]]);
    expect(card.querySelector("ul.topics")).toBeNull();
  });
});

describe("focus mode confirm (D50)", () => {
  const actions = () => ({
    onTurnOn: vi.fn(),
    onTurnOff: vi.fn(),
    onCancel: vi.fn(),
  });

  it("defaults to a 3 hour auto-end, matching the inventory text", () => {
    expect(DEFAULT_FOCUS_HOURS).toBe(3);
    expect(`${DEFAULT_FOCUS_HOURS} hours`).toBe(TEXT_FOCUS_CONFIRM[2]);
  });

  it("focus starts with the injected clock plus the default hours", () => {
    const now = Date.UTC(2026, 10, 26, 9, 0);
    expect(focusEndsAt(() => now)).toBe(now + 3 * 60 * 60 * 1000);
    expect(focusEndsAt(() => now, 1)).toBe(now + 60 * 60 * 1000);
  });

  it("focus is on until the clock reaches the end time, then it is off by itself", () => {
    const start = Date.UTC(2026, 10, 26, 9, 0);
    const endsAt = focusEndsAt(() => start);
    expect(isFocusOn(endsAt, () => start + 2 * 60 * 60 * 1000)).toBe(true);
    expect(isFocusOn(endsAt, () => endsAt - 1)).toBe(true);
    expect(isFocusOn(endsAt, () => endsAt)).toBe(false);
    expect(isFocusOn(null, () => start)).toBe(false);
  });

  it("off shows Turn on and Cancel; Turn on passes the end time from the clock", () => {
    const now = Date.UTC(2026, 10, 26, 9, 0);
    const a = actions();
    const card = renderFocusConfirm(null, () => now, a);
    expect(card.querySelector("h2")?.textContent).toBe(TEXT_FOCUS_CONFIRM[0]);
    expect(card.querySelector(".duration")?.textContent).toBe(
      TEXT_FOCUS_CONFIRM[2],
    );
    expect(buttonLabels(card)).toEqual([
      TEXT_FOCUS_CONFIRM[4],
      TEXT_FOCUS_CONFIRM[6],
    ]);
    card.querySelector<HTMLButtonElement>(".turn-on")?.click();
    expect(a.onTurnOn).toHaveBeenCalledWith(now + 3 * 60 * 60 * 1000);
  });

  it("on shows the end time and Turn off; the clock decides when it is on", () => {
    const start = new Date(2026, 10, 26, 9, 0).getTime();
    const endsAt = focusEndsAt(() => start);
    const a = actions();
    const card = renderFocusConfirm(endsAt, () => start + 1000, a);
    // start 09:00 local + 3 h; literal pins the HH:MM format
    expect(paragraphs(card)).toContain("Focus mode ends at 12:00.");
    expect(formatEndsAt(new Date(2026, 10, 26, 9, 5).getTime())).toBe("09:05");
    expect(buttonLabels(card)).toEqual([
      TEXT_FOCUS_CONFIRM[5],
      TEXT_FOCUS_CONFIRM[6],
    ]);
    card.querySelector<HTMLButtonElement>(".turn-off")?.click();
    expect(a.onTurnOff).toHaveBeenCalledTimes(1);
  });

  it("after the end time the card shows Turn on again", () => {
    const start = new Date(2026, 10, 26, 9, 0).getTime();
    const endsAt = focusEndsAt(() => start);
    const card = renderFocusConfirm(endsAt, () => endsAt + 1, actions());
    expect(buttonLabels(card)).toEqual([
      TEXT_FOCUS_CONFIRM[4],
      TEXT_FOCUS_CONFIRM[6],
    ]);
  });

  it("focus confirm Cancel calls onCancel", () => {
    const a = actions();
    const card = renderFocusConfirm(null, () => 0, a);
    card.querySelector<HTMLButtonElement>(".cancel")?.click();
    expect(a.onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("joke cloud", () => {
  it("shows the joke text and a Close joke button that calls onClose", () => {
    const onClose = vi.fn();
    const card = renderJokeCloud("Why did the packet cross the road?", onClose);
    expect(paragraphs(card)).toEqual(["Why did the packet cross the road?"]);
    expect(card.querySelector("button.x")?.getAttribute("aria-label")).toBe(TEXT_JOKE_CLOUD[0]);
    expect(buttonLabels(card)).toEqual(["×"]);
    card.querySelector<HTMLButtonElement>(".x")?.click();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

// Exam mode as a flag the test flips: the card host reads it and listens for each change.
const exam = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let on = false;
  return {
    listeners,
    isOn: (): boolean => on,
    set(next: boolean): void {
      on = next;
      for (const listener of [...listeners]) listener();
    },
  };
});
vi.mock("../src/examModeContent", () => ({
  contentExamMode: () => ({
    isOn: exam.isOn,
    subscribe(listener: () => void) {
      exam.listeners.add(listener);
      return () => {
        exam.listeners.delete(listener);
      };
    },
  }),
  toggleExamMode: vi.fn(),
}));

describe("card host theme", () => {
  const runtime = { sendMessage: vi.fn(() => Promise.resolve({ ok: true, data: null })) };
  afterEach(() => {
    setOverlayTheme(document, undefined);
    document.getElementById("kata-card-host")?.remove();
    document.getElementById(OVERLAY_HOST_ID)?.remove();
  });

  it("theme dark sets data-theme on the card host and on the overlay host", () => {
    const cards = mountCardHost(document, runtime as never, { theme: "dark" });
    try {
      const overlay = overlayRoot(document);
      expect(document.getElementById("kata-card-host")?.getAttribute("data-theme")).toBe("dark");
      expect(overlay.host.getAttribute("data-theme")).toBe("dark");
    } finally {
      cards.dispose();
    }
  });
});

describe("card host Escape", () => {
  const runtime = { sendMessage: vi.fn(() => Promise.resolve({ ok: true, data: null })) };

  it("Escape closes the open main card and calls onCollapse, as the cross does", () => {
    const onCollapse = vi.fn();
    const cards = mountCardHost(document, runtime as never, { onCollapse });
    try {
      cards.open();
      expect(cards.isOpen()).toBe(true);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(cards.isOpen()).toBe(false);
      expect(onCollapse).toHaveBeenCalledTimes(1);
    } finally {
      cards.dispose();
    }
  });

  it("other keys and a closed card are left alone", () => {
    const onCollapse = vi.fn();
    const cards = mountCardHost(document, runtime as never, { onCollapse });
    try {
      cards.open();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      expect(cards.isOpen()).toBe(true);
      cards.close();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(onCollapse).not.toHaveBeenCalled();
    } finally {
      cards.dispose();
    }
  });

  it("an Escape the page already handled is left to the page", () => {
    const onCollapse = vi.fn();
    const cards = mountCardHost(document, runtime as never, { onCollapse });
    try {
      cards.open();
      const event = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
      event.preventDefault();
      document.dispatchEvent(event);
      expect(cards.isOpen()).toBe(true);
      expect(onCollapse).not.toHaveBeenCalled();
    } finally {
      cards.dispose();
    }
  });

  it("dispose removes the listener, so Escape after dispose does nothing", () => {
    const onCollapse = vi.fn();
    const cards = mountCardHost(document, runtime as never, { onCollapse });
    cards.open();
    cards.dispose();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(onCollapse).not.toHaveBeenCalled();
  });
});

describe("card host quiz", () => {
  /** Lets the awaited mini quiz reply run; fake timers do not stop promise jobs. */
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  };
  const press = (selector: string): void => (queryDeep(document, selector) as HTMLButtonElement | null)?.click();
  const questions = [
    {
      id: 1,
      question: "What is a kata?",
      choices: ["a practised form", "a bird"],
      source_url: "https://example.test/kata",
      tier: 1,
      licence: "CC-BY",
    },
    {
      id: 2,
      question: "What is a sentence?",
      choices: ["a line of words", "a verdict"],
      source_url: "https://example.test/sentence",
      tier: 1,
      licence: "CC-BY",
    },
  ];

  it("Quiz me draws the on-page quiz in the card shadow root and sends no open-panel message", async () => {
    const sendMessage = vi.fn((message: { type: string }) =>
      Promise.resolve(message.type === "panel:miniQuiz" ? { ok: true, data: questions } : { ok: true, data: null }),
    );
    const cards = mountCardHost(document, { sendMessage: sendMessage as never }, {});
    try {
      cards.open();
      press(".quiz");
      await flush();
      const quiz = queryDeep(document, ".card-quiz");
      expect(quiz).not.toBeNull();
      expect(quiz?.textContent).toContain("What is a kata?");
      expect(quiz?.textContent).toContain("a practised form");
      expect(queryDeep(document, ".card-main")).toBeNull();
      expect(sendMessage).toHaveBeenCalledWith({
        type: "panel:miniQuiz",
        scope: { kind: "page", pageUrl: document.location.href },
      });
      expect(sendMessage).not.toHaveBeenCalledWith({ type: "card:openPanel" });
    } finally {
      cards.dispose();
    }
  });

  it("a refused mini quiz reply shows the error line on the quiz card", async () => {
    const sendMessage = vi.fn(() => Promise.resolve({ ok: false, error: "refused" }));
    const cards = mountCardHost(document, { sendMessage: sendMessage as never }, {});
    try {
      cards.open();
      press(".quiz");
      await flush();
      expect(queryDeep(document, ".card-quiz .quiz-status")?.textContent).toBe(QUIZ_RUN_TEXT.error);
    } finally {
      cards.dispose();
    }
  });

  it("Stop quiz returns to the main card", async () => {
    const sendMessage = vi.fn((message: { type: string }) =>
      Promise.resolve(message.type === "panel:miniQuiz" ? { ok: true, data: questions } : { ok: true, data: null }),
    );
    const cards = mountCardHost(document, { sendMessage: sendMessage as never }, {});
    try {
      cards.open();
      press(".quiz");
      await flush();
      expect(queryDeep(document, ".card-quiz")).not.toBeNull();
      press(".card-quiz .stop");
      expect(queryDeep(document, ".card-main")).not.toBeNull();
      expect(queryDeep(document, ".card-quiz")).toBeNull();
    } finally {
      cards.dispose();
    }
  });
});

describe("card host page info", () => {
  const scanReply = {
    ok: true,
    data: { blocks: [{ skipped: false, concepts: [{ state: "new" }, { state: "new" }, { state: "new" }] }] },
  };
  /** Lets the awaited scan and focus replies run; fake timers do not stop promise jobs. */
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  };
  const press = (selector: string): void => (queryDeep(document, selector) as HTMLButtonElement | null)?.click();
  const mountWithPageInfo = (sendMessage: (message: { type: string }) => Promise<unknown>) => {
    const onPageInfo = vi.fn();
    const onUndoable = vi.fn();
    const cards = mountCardHost(document, { sendMessage: sendMessage as never }, { onPageInfo, onUndoable });
    return { cards, onPageInfo, onUndoable };
  };

  it("reports the new count after a scan", async () => {
    const sendMessage = vi.fn((message: { type: string }) =>
      Promise.resolve(message.type === "panel:scanConcepts" ? scanReply : { ok: true, data: null }),
    );
    const { cards, onPageInfo } = mountWithPageInfo(sendMessage);
    try {
      cards.open();
      press(".scan");
      await flush();
      expect(onPageInfo).toHaveBeenLastCalledWith({ newCount: 3, focusOn: false, serverDown: false });
    } finally {
      cards.dispose();
    }
  });

  it("drops the new count when a rescan finds an empty page", async () => {
    const emptyReply = { ok: true, data: { blocks: [{ skipped: false, concepts: [] }] } };
    let reply: unknown = scanReply;
    const sendMessage = vi.fn((message: { type: string }) =>
      Promise.resolve(message.type === "panel:scanConcepts" ? reply : { ok: true, data: null }),
    );
    const { cards, onPageInfo } = mountWithPageInfo(sendMessage);
    try {
      cards.open();
      press(".scan");
      await flush();
      expect(onPageInfo).toHaveBeenLastCalledWith({ newCount: 3, focusOn: false, serverDown: false });
      reply = emptyReply;
      cards.scan();
      await flush();
      expect(onPageInfo).toHaveBeenLastCalledWith({ newCount: null, focusOn: false, serverDown: false });
    } finally {
      cards.dispose();
    }
  });

  it("drops the new count when a rescan is stopped", async () => {
    let reply: Promise<unknown> = Promise.resolve(scanReply);
    const sendMessage = vi.fn((message: { type: string }) =>
      message.type === "panel:scanConcepts" ? reply : Promise.resolve({ ok: true, data: null }),
    );
    const { cards, onPageInfo } = mountWithPageInfo(sendMessage);
    try {
      cards.open();
      press(".scan");
      await flush();
      expect(onPageInfo).toHaveBeenLastCalledWith({ newCount: 3, focusOn: false, serverDown: false });
      reply = new Promise<unknown>(() => undefined);
      cards.scan();
      await flush();
      cards.cancelScan();
      await flush();
      expect(onPageInfo).toHaveBeenLastCalledWith({ newCount: null, focusOn: false, serverDown: false });
    } finally {
      cards.dispose();
    }
  });

  it("Stop ends a running rescan: sends the cancel and drops its count", async () => {
    let reply: Promise<unknown> = Promise.resolve(scanReply);
    const sendMessage = vi.fn((message: { type: string }) =>
      message.type === "panel:scanConcepts"
        ? reply
        : Promise.resolve({ ok: true, data: null }),
    );
    const { cards, onPageInfo } = mountWithPageInfo(sendMessage);
    try {
      cards.open();
      press(".scan");
      await flush();
      expect(onPageInfo).toHaveBeenLastCalledWith({ newCount: 3, focusOn: false, serverDown: false });
      reply = new Promise<unknown>(() => undefined);
      cards.scan();
      await flush();
      expect(queryDeep(document, ".stop")).not.toBeNull();
      press(".stop");
      await flush();
      expect(sendMessage).toHaveBeenCalledWith({ type: "panel:scanCancel" });
      expect(queryDeep(document, ".card-main")).not.toBeNull();
      expect(onPageInfo).toHaveBeenLastCalledWith({ newCount: null, focusOn: false, serverDown: false });
    } finally {
      cards.dispose();
    }
  });

  it("a scan progress event repaints the scan model line and keeps the joke beside the scan card", async () => {
    let listener: ((message: unknown) => void) | undefined;
    const sendMessage = vi.fn((message: { type: string }) => {
      if (message.type === "panel:scanConcepts")
        return new Promise<unknown>(() => undefined);
      if (message.type === "panel:nextJoke")
        return Promise.resolve({ ok: true, data: { text: "A joke" } });
      return Promise.resolve({ ok: true, data: null });
    });
    const runtime = {
      sendMessage,
      onMessage: {
        addListener: (next: (message: unknown) => void) => {
          listener = next;
        },
      },
    };
    const jokeSchedule = {
      isDue: async () => true,
      markShown: async () => undefined,
    };
    const cards = mountCardHost(document, runtime as never, {
      jokeSchedule: jokeSchedule as never,
    });
    try {
      cards.open();
      press(".scan");
      await flush();
      expect(queryDeep(document, ".joke-cloud")).not.toBeNull();
      listener?.({
        type: "scan:progress",
        chunkId: 1,
        state: "running",
        index: 1,
        total: 4,
        provider: "ollama",
        model: "llama3",
      });
      await flush();
      expect(queryDeep(document, ".scan-model")?.textContent).toBe(
        `${PIN_TEXT.provider}: ollama ${PIN_TEXT.model}: llama3`,
      );
      expect(queryDeep(document, ".joke-cloud")).not.toBeNull();
    } finally {
      cards.dispose();
    }
  });

  it("reports server down when the scan cannot reach the server", async () => {
    const sendMessage = vi.fn(() => Promise.reject(new Error("no server")));
    const { cards, onPageInfo } = mountWithPageInfo(sendMessage);
    try {
      cards.open();
      press(".scan");
      await flush();
      expect(onPageInfo).toHaveBeenLastCalledWith({ newCount: null, focusOn: false, serverDown: true });
    } finally {
      cards.dispose();
    }
  });

  it("reports focus on, the undo of focus on, and focus off", async () => {
    const sendMessage = vi.fn(() => Promise.resolve({ ok: true, data: null }));
    const { cards, onPageInfo, onUndoable } = mountWithPageInfo(sendMessage);
    try {
      cards.open();
      press(".focus");
      press(".turn-on");
      expect(onPageInfo).toHaveBeenLastCalledWith({ newCount: null, focusOn: true, serverDown: false });
      // The last onUndoable call hands the card host the undo of focus on.
      const undo = onUndoable.mock.calls.at(-1)?.[0] as () => void;
      undo();
      expect(onPageInfo).toHaveBeenLastCalledWith({ newCount: null, focusOn: false, serverDown: false });
      press(".focus");
      press(".turn-on");
      press(".focus");
      press(".turn-off");
      expect(onPageInfo).toHaveBeenLastCalledWith({ newCount: null, focusOn: false, serverDown: false });
    } finally {
      cards.dispose();
    }
  });

  it("reports focus off by itself when the focus end time passes", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 0, 1, 9, 0, 0));
    const sendMessage = vi.fn(() => Promise.resolve({ ok: true, data: null }));
    const { cards, onPageInfo } = mountWithPageInfo(sendMessage);
    try {
      cards.open();
      press(".focus");
      press(".turn-on");
      expect(onPageInfo).toHaveBeenLastCalledWith({ newCount: null, focusOn: true, serverDown: false });
      vi.advanceTimersByTime(3 * 60 * 60 * 1000 + 1);
      expect(onPageInfo).toHaveBeenLastCalledWith({ newCount: null, focusOn: false, serverDown: false });
    } finally {
      cards.dispose();
      vi.useRealTimers();
    }
  });

  it("undo of focus on restores the earlier end time and writes it back", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 0, 1, 9, 0, 0));
    const now = Date.now();
    // An earlier end time that has passed: focus was off before the card turned it on.
    const earlierEnd = now - 60 * 60 * 1000;
    const sendMessage = vi.fn(() => Promise.resolve({ ok: true, data: null }));
    const onPageInfo = vi.fn();
    const onUndoable = vi.fn();
    const onFocusWrite = vi.fn();
    const cards = mountCardHost(
      document,
      { sendMessage: sendMessage as never },
      { onPageInfo, onUndoable, onFocusWrite, focusEnds: earlierEnd },
    );
    try {
      cards.open();
      press(".focus");
      press(".turn-on");
      expect(onFocusWrite).toHaveBeenLastCalledWith(now + 3 * 60 * 60 * 1000);
      const undo = onUndoable.mock.calls.at(-1)?.[0] as () => void;
      undo();
      expect(onFocusWrite).toHaveBeenLastCalledWith(earlierEnd);
      expect(onPageInfo).toHaveBeenLastCalledWith({ newCount: null, focusOn: false, serverDown: false });
    } finally {
      cards.dispose();
      vi.useRealTimers();
    }
  });
});

describe("card host anchor", () => {
  const pinBox = { left: 900, top: 700, right: 936, bottom: 736 };
  // jsdom lays nothing out: the anchored container measures this size, which a test may change.
  const size = { width: 300, height: 200 };
  let savedWidth: number;
  let savedHeight: number;
  let restoreSizes: Array<() => void> = [];

  beforeEach(() => {
    savedWidth = window.innerWidth;
    savedHeight = window.innerHeight;
    window.innerWidth = 1000;
    window.innerHeight = 800;
    size.width = 300;
    size.height = 200;
    const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(() => size.width);
    const height = vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() => size.height);
    restoreSizes = [() => width.mockRestore(), () => height.mockRestore()];
  });

  afterEach(() => {
    for (const restore of restoreSizes) restore();
    window.innerWidth = savedWidth;
    window.innerHeight = savedHeight;
  });

  const boxOf = (selector: string): HTMLElement | undefined => queryDeep(document, selector)?.parentElement ?? undefined;

  it("opens the card above the pin with its right edge aligned to the pin", () => {
    const cards = mountCardHost(document, { sendMessage: vi.fn(() => Promise.resolve({ ok: true, data: null })) });
    try {
      cards.anchorTo(pinBox);
      cards.open();
      expect(boxOf(".card-main")?.style.left).toBe("636px");
      expect(boxOf(".card-main")?.style.top).toBe("492px");
    } finally {
      cards.dispose();
    }
  });

  it("follows a new pin box and left-aligns when there is no room to the left of the pin", () => {
    const cards = mountCardHost(document, { sendMessage: vi.fn(() => Promise.resolve({ ok: true, data: null })) });
    try {
      cards.open();
      cards.anchorTo({ left: 10, top: 700, right: 46, bottom: 736 });
      expect(boxOf(".card-main")?.style.left).toBe("10px");
      expect(boxOf(".card-main")?.style.top).toBe("492px");
    } finally {
      cards.dispose();
    }
  });

  it("flips below the pin when there is no room above it", () => {
    const cards = mountCardHost(document, { sendMessage: vi.fn(() => Promise.resolve({ ok: true, data: null })) });
    try {
      cards.anchorTo({ left: 900, top: 20, right: 936, bottom: 56 });
      cards.open();
      expect(boxOf(".card-main")?.style.top).toBe("64px");
    } finally {
      cards.dispose();
    }
  });

  it("stays inside the viewport when neither side fits: the larger side, capped to its free space", () => {
    const cards = mountCardHost(document, { sendMessage: vi.fn(() => Promise.resolve({ ok: true, data: null })) });
    try {
      cards.anchorTo({ left: 900, top: 10, right: 936, bottom: 800 });
      cards.open();
      expect(boxOf(".card-main")?.style.top).toBe("0px");
      expect(boxOf(".card-main")?.style.maxHeight).toBe("2px");
    } finally {
      cards.dispose();
    }
  });

  it("neither side fits and below has more room: the card sits below the pin, capped to the room below", () => {
    size.height = 1000;
    const cards = mountCardHost(document, { sendMessage: vi.fn(() => Promise.resolve({ ok: true, data: null })) });
    try {
      cards.anchorTo({ left: 900, top: 300, right: 936, bottom: 400 });
      cards.open();
      expect(boxOf(".card-main")?.style.top).toBe("408px");
      expect(boxOf(".card-main")?.style.maxHeight).toBe("392px");
      expect(boxOf(".card-main")?.style.overflowY).toBe("auto");
    } finally {
      cards.dispose();
    }
  });

  it("a card that fits above is capped to the room above and does not overlap the pin", () => {
    const cards = mountCardHost(document, { sendMessage: vi.fn(() => Promise.resolve({ ok: true, data: null })) });
    try {
      cards.anchorTo(pinBox);
      cards.open();
      const top = Number.parseFloat(boxOf(".card-main")?.style.top ?? "NaN");
      expect(boxOf(".card-main")?.style.maxHeight).toBe("692px");
      expect(top + size.height).toBeLessThanOrEqual(pinBox.top);
    } finally {
      cards.dispose();
    }
  });

  it("places the cards again when their content grows, and disconnects the observer on dispose", () => {
    const observers: FakeResizeObserver[] = [];
    class FakeResizeObserver {
      readonly callback: () => void;
      readonly observed: Element[] = [];
      disconnected = false;
      constructor(callback: () => void) {
        this.callback = callback;
        observers.push(this);
      }
      observe(target: Element): void {
        this.observed.push(target);
      }
      disconnect(): void {
        this.disconnected = true;
      }
    }
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
    const cards = mountCardHost(document, { sendMessage: vi.fn(() => Promise.resolve({ ok: true, data: null })) });
    try {
      cards.anchorTo(pinBox);
      cards.open();
      expect(boxOf(".card-main")?.style.top).toBe("492px");
      size.height = 100;
      observers[0]?.callback();
      expect(boxOf(".card-main")?.style.top).toBe("492px");
      frames.splice(0).forEach((frame) => frame(0));
      expect(boxOf(".card-main")?.style.top).toBe("592px");
      expect(observers[0]?.observed.length).toBe(1);
      const mainBox = boxOf(".card-main");
      size.height = 200;
      observers[0]?.callback();
      cards.dispose();
      frames.splice(0).forEach((frame) => frame(0));
      expect(mainBox?.style.top).toBe("592px");
    } finally {
      cards.dispose();
      vi.unstubAllGlobals();
    }
    expect(observers[0]?.disconnected).toBe(true);
  });

  it("places the cards again when the container content mutates, and disconnects the observer on dispose", () => {
    const observers: FakeMutationObserver[] = [];
    class FakeMutationObserver {
      readonly callback: () => void;
      readonly observed: Element[] = [];
      disconnected = false;
      constructor(callback: () => void) {
        this.callback = callback;
        observers.push(this);
      }
      observe(target: Element): void {
        this.observed.push(target);
      }
      disconnect(): void {
        this.disconnected = true;
      }
    }
    vi.stubGlobal("MutationObserver", FakeMutationObserver);
    const cards = mountCardHost(document, { sendMessage: vi.fn(() => Promise.resolve({ ok: true, data: null })) });
    try {
      cards.anchorTo(pinBox);
      cards.open();
      expect(boxOf(".card-main")?.style.top).toBe("492px");
      size.height = 100;
      observers[0]?.callback();
      expect(boxOf(".card-main")?.style.top).toBe("592px");
      expect(observers[0]?.observed.length).toBe(1);
    } finally {
      cards.dispose();
      vi.unstubAllGlobals();
    }
    expect(observers[0]?.disconnected).toBe(true);
  });

  it("measures the cards again when their content changes size", () => {
    const cards = mountCardHost(document, { sendMessage: vi.fn(() => Promise.resolve({ ok: true, data: null })) });
    try {
      cards.anchorTo(pinBox);
      cards.open();
      size.height = 100;
      cards.pageChanged();
      expect(boxOf(".page-changed")?.style.top).toBe("592px");
    } finally {
      cards.dispose();
    }
  });

  it("puts the page-changed prompt in the same anchored box as the card", () => {
    const cards = mountCardHost(document, { sendMessage: vi.fn(() => Promise.resolve({ ok: true, data: null })) });
    try {
      cards.anchorTo(pinBox);
      cards.pageChanged();
      expect(boxOf(".page-changed")?.style.left).toBe("636px");
      expect(boxOf(".page-changed")?.style.top).toBe("492px");
    } finally {
      cards.dispose();
    }
  });

  it("page changed closes the open scan card, so the prompt is the only card", () => {
    const cards = mountCardHost(document, { sendMessage: vi.fn(() => new Promise<never>(() => undefined)) });
    try {
      cards.anchorTo(pinBox);
      cards.scan();
      expect(queryDeep(document, ".card-main")).toBeNull();
      expect(queryDeep(document, ".card:not(.page-changed)")).not.toBeNull();
      cards.pageChanged();
      expect(queryDeep(document, ".page-changed")).not.toBeNull();
      expect(queryDeep(document, ".card:not(.page-changed)")).toBeNull();
    } finally {
      cards.dispose();
    }
  });
});

describe("card host open", () => {
  it("mounts the main card with its text and buttons into the shadow root", () => {
    const sendMessage = vi.fn(() => Promise.resolve({ ok: true, data: null }));
    const cards = mountCardHost(document, { sendMessage });
    try {
      expect(queryDeep(document, ".card-main")).toBeNull();
      cards.open();
      const card = queryDeep(document, ".card-main");
      expect(card).not.toBeNull();
      expect(card?.querySelector("h3")?.textContent).toBeTruthy();
      expect(card?.querySelectorAll("button").length).toBeGreaterThan(0);
    } finally {
      cards.dispose();
    }
  });

  it("the main card's exam button follows exam mode while the card is shown", () => {
    const sendMessage = vi.fn(() => Promise.resolve({ ok: true, data: null }));
    const cards = mountCardHost(document, { sendMessage });
    try {
      cards.open();
      expect(queryDeep(document, ".exam-mode.on")).toBeNull();
      exam.set(true);
      expect(queryDeep(document, ".exam-mode.on")).not.toBeNull();
      exam.set(false);
      expect(queryDeep(document, ".exam-mode.on")).toBeNull();
      expect(queryDeep(document, ".exam-mode")).not.toBeNull();
      cards.close();
      expect(exam.listeners.size).toBe(0);
    } finally {
      cards.dispose();
      exam.set(false);
    }
  });

  it("the main card's exam button toggles exam mode to the opposite of the flag", () => {
    const sendMessage = vi.fn(() => Promise.resolve({ ok: true, data: null }));
    const toggle = vi.mocked(toggleExamMode);
    toggle.mockClear();
    const cards = mountCardHost(document, { sendMessage });
    try {
      cards.open();
      exam.set(false);
      queryDeep(document, ".exam-mode")?.dispatchEvent(new MouseEvent("click"));
      expect(toggle).toHaveBeenLastCalledWith(true);
      exam.set(true);
      queryDeep(document, ".exam-mode.on")?.dispatchEvent(new MouseEvent("click"));
      expect(toggle).toHaveBeenLastCalledWith(false);
      expect(toggle).toHaveBeenCalledTimes(2);
    } finally {
      cards.dispose();
      exam.set(false);
      toggle.mockClear();
    }
  });

  it("the exam button keeps following exam mode after the page-changed prompt is closed with Back", () => {
    const sendMessage = vi.fn(() => Promise.resolve({ ok: true, data: null }));
    const cards = mountCardHost(document, { sendMessage });
    try {
      cards.open();
      cards.pageChanged();
      queryDeep(document, ".page-changed .x")?.dispatchEvent(new MouseEvent("click"));
      exam.set(true);
      expect(queryDeep(document, ".exam-mode.on")).not.toBeNull();
      exam.set(false);
      expect(queryDeep(document, ".exam-mode.on")).toBeNull();
    } finally {
      cards.dispose();
      exam.set(false);
    }
  });
});

describe("card host dispose", () => {
  it("dispose removes the runtime progress listener and the host element", () => {
    const addListener = vi.fn();
    const removeListener = vi.fn();
    const runtime = {
      sendMessage: vi.fn(() => Promise.resolve({ ok: true, data: null })),
      onMessage: { addListener, removeListener },
    };
    const cards = mountCardHost(document, runtime as never);
    expect(addListener).toHaveBeenCalledTimes(1);
    expect(cards.element.isConnected).toBe(true);
    const listener = addListener.mock.calls[0]?.[0] as unknown;
    cards.dispose();
    expect(removeListener).toHaveBeenCalledWith(listener);
    expect(cards.element.isConnected).toBe(false);
  });
});
