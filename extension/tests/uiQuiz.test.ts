import { describe, expect, it, vi } from "vitest";
import { renderQuizEnd, type QuizEndActions } from "../src/ui/panel/quizEnd";
import { renderQuizRun } from "../src/ui/panel/quizRun";
import { renderQuizPin } from "../src/ui/overlay/quizPin";
import { renderReviewQuiz } from "../src/sidepanelReviewView";
import { answered, choose, next, startRun } from "../src/ui/choiceQuizRun";
import type { MiniQuizAnswerOut } from "../src/coreClientTracks";
import type { MiniQuestion } from "../src/coreClientTypes";
import { QUIZ_MARK_KNOWN_LABEL, QUIZ_NEXT_LABEL, quizResultText } from "../src/ui/quizStrings";
import { REVIEW_QUIZ_EMPTY, TEXT_INLINE_QUIZ_PIN, TEXT_QUIZ_END, TEXT_QUIZ_RUN, TRACK_QUIZ_EMPTY } from "../src/ui/strings";
import type { PanelMessage, PanelReply } from "../src/messages";
import type { PanelState } from "../src/sidepanel";
import type { PanelChromeLike } from "../src/sidepanelBoot";
import type { ExamModeWiring } from "../src/sidepanelExamMode";
import { buildPanelHandlers, panelSend } from "../src/sidepanelHandlers";
import type { TokenStore } from "../src/tokenStore";

const QUESTION: MiniQuestion = {
  id: 1,
  question: "What does SYN do?",
  choices: ["Opens a connection", "Closes a socket", "Sends a reset", "Pings a host"],
  source_url: "https://example.test/ref",
  tier: 1,
  licence: "CC-BY",
};

const ANSWER: MiniQuizAnswerOut = {
  correct: true,
  right_index: 0,
  quote: "SYN starts the handshake.",
  concept: { id: 5, label: "SYN", state: "known" },
  state: "known",
};

const ACTIONS = {
  onChoose: vi.fn(),
  onNext: vi.fn(),
  onFinish: vi.fn(),
  onStop: vi.fn(),
  onRetry: vi.fn(),
  onMarkKnown: vi.fn(),
};

/** Plain button with the given visible text inside root; fails the test when there is none. */
function plainButtonNamed(root: HTMLElement, text: string): HTMLElement {
  const found = [...root.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === text);
  if (found === undefined) throw new Error(`no button "${text}"`);
  return found;
}

/** Button with the given visible text inside root; fails the test when there is none. */
function buttonNamed(root: HTMLElement, text: string): HTMLElement {
  const found = [...root.querySelectorAll<HTMLElement>("wa-button")].find((b) => b.textContent === text);
  if (found === undefined) throw new Error(`no button "${text}"`);
  return found;
}

/** State icon button of a quiz row (state-new, state-learning or state-known); fails when there is none. */
function stateIcon(root: HTMLElement, state: "new" | "learning" | "known"): HTMLElement {
  const found = root.querySelector<HTMLElement>(`button.state-${state}, wa-button.state-${state}`);
  if (found === null) throw new Error(`no state icon "${state}"`);
  return found;
}

describe("quiz run", () => {
  it("ready draws the choice quiz view: the question and one button per choice, no status line", () => {
    const actions = { ...ACTIONS, onChoose: vi.fn() };
    const screen = renderQuizRun({ state: "ready", run: startRun([QUESTION]) }, actions);
    expect(screen.querySelector(".status")).toBeNull();
    expect(screen.querySelector(".question")?.textContent).toBe("What does SYN do?");
    const choices = screen.querySelectorAll(".quiz-choice");
    expect(choices).toHaveLength(4);
    (choices[1]?.querySelector("button") as HTMLElement).click();
    expect(actions.onChoose).toHaveBeenCalledWith(1);
  });

  it("an answered run draws the verdict with the quote, the source and Next", () => {
    const actions = { ...ACTIONS, onNext: vi.fn() };
    const run = answered(choose(startRun([QUESTION]), 0), ANSWER);
    const screen = renderQuizRun({ state: "ready", run }, actions);
    expect(screen.querySelector(".quiz-quote")?.textContent).toBe("SYN starts the handshake.");
    expect(screen.querySelector(".quiz-source")?.textContent).toContain("https://example.test/ref");
    plainButtonNamed(screen, QUIZ_NEXT_LABEL).click();
    expect(actions.onNext).toHaveBeenCalledOnce();
  });

  it("a finished run draws the result screen with the score, Mark as Known and Finish", () => {
    const actions = { ...ACTIONS, onMarkKnown: vi.fn(), onFinish: vi.fn() };
    const run = next(answered(choose(startRun([QUESTION]), 0), ANSWER));
    const screen = renderQuizRun({ state: "ready", run }, actions);
    expect(screen.querySelector(".quiz-score")?.textContent).toBe(quizResultText(1, 1));
    plainButtonNamed(screen, QUIZ_MARK_KNOWN_LABEL).click();
    expect(actions.onMarkKnown).toHaveBeenCalledWith(5);
    buttonNamed(screen, TEXT_QUIZ_RUN[2]).click();
    expect(actions.onFinish).toHaveBeenCalledOnce();
  });

  it("always shows Stop quiz and calls onStop", () => {
    const actions = { ...ACTIONS, onStop: vi.fn() };
    const screen = renderQuizRun({ state: "ready", run: startRun([QUESTION]) }, actions);
    buttonNamed(screen, TEXT_QUIZ_RUN[3]).click();
    expect(actions.onStop).toHaveBeenCalledOnce();
  });

  it("shows the writing line while loading and no question", () => {
    const screen = renderQuizRun({ state: "loading" }, ACTIONS);
    expect(screen.querySelector(".status")?.textContent).toBe(TEXT_QUIZ_RUN[9]);
    expect(screen.querySelector(".question")).toBeNull();
  });

  it("a track quiz with no question says it comes from the pages of this track, and where to add one", () => {
    const run = { status: "empty" as const, scope: { kind: "track" as const, trackId: 7 } };
    const screen = renderReviewQuiz(run, ACTIONS);
    expect(screen.querySelector(".status")?.textContent).toBe(TRACK_QUIZ_EMPTY);
    expect(TRACK_QUIZ_EMPTY).toContain("pages of this track");
    expect(TRACK_QUIZ_EMPTY).toContain("Add a page to this track");
  });

  it("the Review tab keeps its own empty line when no question exists", () => {
    const run = { status: "empty" as const };
    const screen = renderReviewQuiz(run, ACTIONS);
    expect(screen.querySelector(".status")?.textContent).toBe(REVIEW_QUIZ_EMPTY);
  });

  it("shows the could-not-write line on error", () => {
    const screen = renderQuizRun({ state: "error" }, ACTIONS);
    expect(screen.querySelector(".status")?.textContent).toBe(TEXT_QUIZ_RUN[7]);
  });

  it("shows the server-down line offline and still offers Stop quiz", () => {
    const screen = renderQuizRun({ state: "offline" }, ACTIONS);
    expect(screen.querySelector(".status")?.textContent).toBe(TEXT_QUIZ_RUN[8]);
    expect(buttonNamed(screen, TEXT_QUIZ_RUN[3])).toBeDefined();
  });
});

/** Quiz-end actions with no-op defaults; each test overrides what it checks. */
function end(over: Partial<QuizEndActions> = {}): QuizEndActions {
  return { onSet: vi.fn(async () => {}), onAddToList: vi.fn(), onSummary: vi.fn(), onDone: vi.fn(), ...over };
}

describe("quiz end", () => {
  const concepts = [
    { id: 7, label: "SYN", synced: true },
    { id: 9, label: "ACK", synced: false },
  ];

  it("shows the title, note and one row per concept", () => {
    const screen = renderQuizEnd({ concepts }, end());
    expect(screen.querySelector("h2")?.textContent).toBe(TEXT_QUIZ_END[1]);
    expect(screen.querySelector(".note")?.textContent).toBe(TEXT_QUIZ_END[2]);
    expect(screen.querySelectorAll(".concept")).toHaveLength(2);
  });

  it("shows New, Learning and Known as state icons in that order, one set per row", () => {
    const screen = renderQuizEnd({ concepts }, end());
    const row = screen.querySelector(".concept") as HTMLElement;
    const labels = [...row.querySelectorAll("button.state-button, wa-button.state-button")].map((b) =>
      b.getAttribute("aria-label"),
    );
    expect(labels).toEqual(["New", "Learning", "Known"]);
    expect(row.querySelectorAll(".state-menu")).toHaveLength(1);
  });

  it("shows Not synced only for unsynced marks", () => {
    const screen = renderQuizEnd({ concepts }, end());
    const badges = [...screen.querySelectorAll(".concept")].map((row) => row.querySelector(".badge")?.textContent ?? null);
    expect(badges).toEqual([null, TEXT_QUIZ_END[7]]);
  });

  it("sends the concept id and state from Mark as New and Mark as Known", () => {
    const onSet = vi.fn(async () => {});
    const screen = renderQuizEnd({ concepts }, end({ onSet }));
    const firstRow = screen.querySelector(".concept") as HTMLElement;
    stateIcon(firstRow, "new").click();
    stateIcon(firstRow, "known").click();
    expect(onSet).toHaveBeenNthCalledWith(1, 7, "new");
    expect(onSet).toHaveBeenNthCalledWith(2, 7, "known");
  });

  it("shows Not synced on a row whose mark the core rejects", async () => {
    const onSet = vi.fn(() => Promise.reject(new Error("core down")));
    const screen = renderQuizEnd({ concepts: [concepts[0]] }, end({ onSet }));
    const row = screen.querySelector(".concept") as HTMLElement;
    expect(row.querySelector(".badge")).toBeNull();
    stateIcon(row, "known").click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onSet).toHaveBeenCalledOnce();
    expect(row.querySelector(".badge")?.textContent).toBe(TEXT_QUIZ_END[7]);
    stateIcon(row, "new").click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(row.querySelectorAll(".badge")).toHaveLength(1);
  });

  it("clears Not synced after a successful mark", async () => {
    const screen = renderQuizEnd({ concepts: [concepts[1]] }, end());
    const row = screen.querySelector(".concept") as HTMLElement;
    expect(row.querySelector(".badge")).not.toBeNull();
    stateIcon(row, "known").click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(row.querySelector(".badge")).toBeNull();
  });

  it("marks the state icon of the saved state as pressed after a successful mark", async () => {
    const screen = renderQuizEnd({ concepts: [concepts[1]] }, end());
    const row = screen.querySelector(".concept") as HTMLElement;
    expect(stateIcon(row, "known").getAttribute("aria-pressed")).toBe("false");
    stateIcon(row, "known").click();
    await vi.waitFor(() => expect(stateIcon(row, "known").getAttribute("aria-pressed")).toBe("true"));
    expect(stateIcon(row, "new").getAttribute("aria-pressed")).toBe("false");
  });

  it("calls onAddToList with the concept id from Add to list", () => {
    const onAddToList = vi.fn();
    const screen = renderQuizEnd({ concepts }, end({ onAddToList }));
    buttonNamed(screen.querySelectorAll<HTMLElement>(".concept")[1], TEXT_QUIZ_END[5]).click();
    expect(onAddToList).toHaveBeenCalledWith(9);
  });

  it("shows the summary button text from the inventory and calls onSummary", () => {
    const onSummary = vi.fn();
    const screen = renderQuizEnd({ concepts }, end({ onSummary }));
    buttonNamed(screen, TEXT_QUIZ_END[4]).click();
    expect(onSummary).toHaveBeenCalledOnce();
  });

  it("calls onDone from Done", () => {
    const onDone = vi.fn();
    const screen = renderQuizEnd({ concepts: [] }, end({ onDone }));
    buttonNamed(screen, TEXT_QUIZ_END[6]).click();
    expect(onDone).toHaveBeenCalledOnce();
  });
});

describe("section quiz pin", () => {
  const start = () => ({ onStart: vi.fn() });

  it("shows the pin with its label and question count when ready", () => {
    const card = renderQuizPin(document, { newConceptCount: 3, focus: false, offline: false }, start());
    expect(card).not.toBeNull();
    const button = card?.querySelector("button");
    expect(button?.textContent).toBe(TEXT_INLINE_QUIZ_PIN[0]);
    expect(button?.disabled).toBe(false);
    expect(card?.querySelector(".quiz-pin-count")?.textContent).toBe(TEXT_INLINE_QUIZ_PIN[1]);
  });

  it("hides the pin in focus mode", () => {
    expect(renderQuizPin(document, { newConceptCount: 3, focus: true, offline: false }, start())).toBeNull();
  });

  it("hides the pin when the section has no new concepts", () => {
    expect(renderQuizPin(document, { newConceptCount: 0, focus: false, offline: false }, start())).toBeNull();
  });

  it("disables the button and shows the server-down line offline", () => {
    const card = renderQuizPin(document, { newConceptCount: 3, focus: false, offline: true }, start());
    expect(card?.querySelector("button")?.disabled).toBe(true);
    expect(card?.querySelector(".menu-status")?.textContent).toBe(TEXT_QUIZ_RUN[8]);
  });

  it("calls onStart when the button is clicked", () => {
    const actions = start();
    const card = renderQuizPin(document, { newConceptCount: 3, focus: false, offline: false }, actions);
    card?.querySelector("button")?.click();
    expect(actions.onStart).toHaveBeenCalledOnce();
  });
});

/** A handler set over a fake runtime; `replies` answer each panel message in turn. */
function tabQuizHarness(replies: Array<Promise<PanelReply> | PanelReply>) {
  const sendMessage = vi.fn((_message: PanelMessage) => {
    const next = replies.shift();
    return Promise.resolve(next ?? { ok: true, data: [] });
  });
  const api = { runtime: { sendMessage } } as unknown as PanelChromeLike;
  const state: PanelState = { session: null, status: { kind: "idle" }, tab: "scan" };
  const handlers = buildPanelHandlers({
    api,
    state,
    tokens: {} as unknown as TokenStore,
    draw: vi.fn(),
    send: <T>(message: PanelMessage) => panelSend<T>(api, message),
    examMode: {
      handlers: {},
      loadExamMode: () => Promise.resolve(),
      endInFlight: () => false,
    } as unknown as ExamModeWiring,
  });
  return { sendMessage, state, handlers };
}

const SCAN_PAGE: PanelReply = {
  ok: true,
  data: { pageKey: "k", url: "https://example.test/p", title: "P", text: "Body" },
};

describe("quiz run and tab change", () => {
  it("clears a page quiz run when the tab changes to Library", async () => {
    const { state, handlers } = tabQuizHarness([SCAN_PAGE, { ok: true, data: [MINI_QUESTION] }]);

    await handlers.onScanQuiz?.();
    expect(state.reviewQuiz?.status).toBe("ready");

    await handlers.onTab("review");
    expect(state.reviewQuiz).toBeNull();
  });

  it("starts no quiz run when the tab changed while the page was read", async () => {
    let resolvePage: (reply: PanelReply) => void = () => {};
    const page = new Promise<PanelReply>((done) => {
      resolvePage = done;
    });
    const { sendMessage, state, handlers } = tabQuizHarness([page]);

    const scan = handlers.onScanQuiz?.();
    await handlers.onTab("tracks");
    resolvePage(SCAN_PAGE);
    await scan;

    const miniQuizSent = sendMessage.mock.calls.some(([message]) => message.type === "panel:miniQuiz");
    expect(miniQuizSent).toBe(false);
    expect(state.reviewQuiz).toBeNull();
  });

  it("starts no quiz run when Library was opened while the page was read and its reply is still pending", async () => {
    let resolveReview: (reply: PanelReply) => void = () => {};
    const review = new Promise<PanelReply>((done) => {
      resolveReview = done;
    });
    let resolvePage: (reply: PanelReply) => void = () => {};
    const page = new Promise<PanelReply>((done) => {
      resolvePage = done;
    });
    const { sendMessage, state, handlers } = tabQuizHarness([page, review]);

    const scan = handlers.onScanQuiz?.();
    const library = handlers.onTab("review");
    resolvePage(SCAN_PAGE);
    await scan;

    const miniQuizSent = sendMessage.mock.calls.some(([message]) => message.type === "panel:miniQuiz");
    expect(miniQuizSent).toBe(false);
    expect(state.reviewQuiz).toBeNull();

    resolveReview({ ok: true, data: [] });
    await library;
    expect(state.reviewQuiz).toBeNull();
  });
});

const MINI_QUESTION: MiniQuestion = {
  id: 1,
  question: "Question 1?",
  choices: ["a", "b", "c"],
  source_url: "https://example.test/ref",
  tier: 1,
  licence: "CC-BY",
};
