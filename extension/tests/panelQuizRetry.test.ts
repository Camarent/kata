import { afterEach, describe, expect, it, vi } from "vitest";
import type { MiniQuestion } from "../src/coreClientTypes";
import type { PanelMessage, PanelReply } from "../src/messages";
import type { PanelState } from "../src/sidepanel";
import type { PanelChromeLike } from "../src/sidepanelBoot";
import type { ExamModeWiring } from "../src/sidepanelExamMode";
import { buildPanelHandlers, panelSend } from "../src/sidepanelHandlers";
import type { TokenStore } from "../src/tokenStore";
import { renderTracksView } from "../src/trackViews";
import { renderReviewQuiz } from "../src/sidepanelReviewView";
import { REVIEW_QUIZ_EMPTY, TRACK_QUIZ_EMPTY } from "../src/ui/strings";
import { studyMessage } from "../src/ui/userMessage";
import { MINI_QUIZ_TIMEOUT_MS, QUIZ_RETRY_LABEL } from "../src/ui/quizStrings";

afterEach(() => {
  vi.useRealTimers();
});

const miniQuestion = (id: number): MiniQuestion => ({
  id,
  question: `Question ${id}?`,
  choices: ["a", "b", "c"],
  source_url: "https://example.test/ref",
  tier: 1,
  licence: "CC-BY",
});

/** A reply the test resolves by hand, so a late reply can follow a Stop or a Retry. */
function deferredReply(): {
  promise: Promise<PanelReply>;
  resolve: (reply: PanelReply) => void;
} {
  let resolve: (reply: PanelReply) => void = () => {};
  const promise = new Promise<PanelReply>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Panel handlers over a fake runtime; `replies` answer each panel message in turn. */
function quizHarness(replies: Array<Promise<PanelReply> | PanelReply>) {
  const sendMessage = vi.fn((_message: PanelMessage) => {
    const next = replies.shift();
    return Promise.resolve(next ?? { ok: true, data: [] });
  });
  const api = { runtime: { sendMessage } } as unknown as PanelChromeLike;
  const state: PanelState = {
    session: null,
    status: { kind: "idle" },
    trackScreen: { kind: "detail", trackId: 7 },
    tab: "tracks",
  };
  const draw = vi.fn();
  // The quiz path never reads the token store or the exam mode wiring; the fakes only satisfy buildPanelHandlers.
  const handlers = buildPanelHandlers({
    api,
    state,
    tokens: {} as unknown as TokenStore,
    draw,
    send: <T>(message: PanelMessage) => panelSend<T>(api, message),
    examMode: {
      handlers: {},
      loadExamMode: () => Promise.resolve(),
      endInFlight: () => false,
    } as unknown as ExamModeWiring,
  });
  return { sendMessage, state, handlers };
}

/** Waits until the pending mini quiz replies have settled (one macrotask; real timers only). */
async function flush(): Promise<void> {
  await new Promise<void>((done) => {
    setTimeout(done, 0);
  });
}

/** The track screen as the panel draws it, as text. */
function trackScreenText(state: PanelState, handlers: ReturnType<typeof quizHarness>["handlers"]): string {
  return renderTracksView(state, handlers).textContent ?? "";
}

/** The answer reply of the first question. */
const answer = {
  correct: true,
  right_index: 0,
  quote: "SYN starts the handshake.",
  concept: { id: 5, label: "SYN" },
};

/** The Finish button of a rendered quiz-run screen; fails the test when there is none. */
function finishButton(screen: HTMLElement): HTMLElement {
  const found = screen.querySelector<HTMLElement>("wa-button.btn.finish");
  if (found === null) throw new Error("no finish button on the result screen");
  return found;
}

describe("track quiz", () => {
  it("pressing Quiz this track sends the mini quiz request and shows its questions", async () => {
    const { sendMessage, state, handlers } = quizHarness([
      { ok: true, data: [miniQuestion(1)] },
    ]);

    handlers.trackDetail?.onQuiz?.();
    await flush();

    expect(sendMessage).toHaveBeenCalledWith({
      type: "panel:miniQuiz",
      scope: { kind: "track", trackId: 7 },
    });
    expect(state.reviewQuiz?.status).toBe("ready");
    expect(trackScreenText(state, handlers)).toContain("Question 1?");
  });

  it("Retry on a track quiz sends the same track scope again", async () => {
    const { sendMessage, state, handlers } = quizHarness([
      { ok: false, error: "down" },
      { ok: true, data: [miniQuestion(2)] },
    ]);

    handlers.trackDetail?.onQuiz?.();
    await flush();
    handlers.quizRun?.onRetry();
    await flush();

    expect(sendMessage).toHaveBeenNthCalledWith(2, {
      type: "panel:miniQuiz",
      scope: { kind: "track", trackId: 7 },
    });
    expect(state.reviewQuiz?.status).toBe("ready");
  });

  it("Finish on the result screen of a track quiz returns to the track detail it came from", async () => {
    const { state, handlers } = quizHarness([
      { ok: true, data: [miniQuestion(1)] },
      { ok: true, data: answer },
    ]);

    handlers.trackDetail?.onQuiz?.();
    await flush();
    handlers.quizRun?.onChoose(0);
    await flush();
    handlers.quizRun?.onNext();
    finishButton(renderTracksView(state, handlers)).click();

    expect(state.tab).toBe("tracks");
    expect(state.trackScreen).toEqual({ kind: "detail", trackId: 7 });
    expect(state.reviewQuiz).toBeNull();
  });

  it("returning to Tracks after a track quiz opens the track detail, not a loading quiz", async () => {
    const { state, handlers } = quizHarness([{ ok: true, data: [miniQuestion(1)] }]);

    handlers.trackDetail?.onQuiz?.();
    await flush();
    await handlers.onTab("scan");
    await handlers.onTab("tracks");

    expect(state.trackScreen).toEqual({ kind: "detail", trackId: 7 });
    expect(state.reviewQuiz).toBeFalsy();
  });
});

describe("review quiz run tab change", () => {
  it("Quiz me on the Review tab sends no scope", async () => {
    const { sendMessage, handlers } = quizHarness([{ ok: true, data: [miniQuestion(1)] }]);

    handlers.onReviewQuiz?.();
    await flush();

    const sent = sendMessage.mock.calls[0]?.[0];
    expect(sent).toEqual({ type: "panel:miniQuiz" });
    expect(sent).not.toHaveProperty("scope");
  });

  it("leaving the Review tab during its quiz clears the run, so no loading quiz stays", async () => {
    const { state, handlers } = quizHarness([{ ok: true, data: [miniQuestion(1)] }]);

    handlers.onReviewQuiz?.();
    await flush();
    await handlers.onTab("scan");

    expect(state.reviewQuiz).toBeNull();
    expect(state.tab).toBe("scan");
  });

  it("Finish on the Review tab result screen clears the run", async () => {
    const { state, handlers } = quizHarness([
      { ok: true, data: [miniQuestion(1)] },
      { ok: true, data: answer },
    ]);

    handlers.onReviewQuiz?.();
    await flush();
    handlers.quizRun?.onChoose(0);
    await flush();
    handlers.quizRun?.onNext();
    const run = state.reviewQuiz;
    if (run == null || handlers.quizRun === undefined) throw new Error("no review run");
    finishButton(renderReviewQuiz(run, handlers.quizRun)).click();

    expect(state.reviewQuiz).toBeNull();
  });
});

describe("quiz run retry", () => {
  it("an empty reply shows the no-questions line with Retry", async () => {
    const { state, handlers } = quizHarness([{ ok: true, data: [] }]);

    handlers.trackDetail?.onQuiz?.();
    await flush();

    expect(state.reviewQuiz?.status).toBe("empty");
    const text = trackScreenText(state, handlers);
    expect(text).toContain(TRACK_QUIZ_EMPTY);
    expect(text).toContain(QUIZ_RETRY_LABEL);
  });

  it("an error reply shows the error line with Retry, and Retry asks again", async () => {
    const { sendMessage, state, handlers } = quizHarness([
      { ok: false, error: "down" },
      { ok: true, data: [miniQuestion(2)] },
    ]);

    handlers.trackDetail?.onQuiz?.();
    await flush();
    expect(state.reviewQuiz?.status).toBe("error");
    expect(trackScreenText(state, handlers)).toContain(QUIZ_RETRY_LABEL);

    handlers.quizRun?.onRetry();
    await flush();

    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(state.reviewQuiz?.status).toBe("ready");
  });

  it("a reply slower than MINI_QUIZ_TIMEOUT_MS shows the error line with Retry", async () => {
    vi.useFakeTimers();
    const reply = deferredReply();
    const { state, handlers } = quizHarness([reply.promise]);

    void handlers.trackDetail?.onQuiz?.();
    expect(state.reviewQuiz?.status).toBe("loading");
    vi.advanceTimersByTime(MINI_QUIZ_TIMEOUT_MS);

    expect(state.reviewQuiz?.status).toBe("error");
    expect(trackScreenText(state, handlers)).toContain(QUIZ_RETRY_LABEL);
  });

  it("a reply that arrives after Stop changes nothing", async () => {
    const reply = deferredReply();
    const { state, handlers } = quizHarness([reply.promise]);

    handlers.trackDetail?.onQuiz?.();
    handlers.quizRun?.onStop();
    expect(state.reviewQuiz).toBeNull();
    reply.resolve({ ok: true, data: [miniQuestion(3)] });
    await flush();

    expect(state.reviewQuiz).toBeNull();
  });

  it("a reply that arrives after Retry is dropped and the Retry run shows", async () => {
    const first = deferredReply();
    const { state, handlers } = quizHarness([
      first.promise,
      { ok: true, data: [miniQuestion(4)] },
    ]);

    handlers.trackDetail?.onQuiz?.();
    handlers.quizRun?.onRetry();
    await flush();
    first.resolve({ ok: true, data: [miniQuestion(5)] });
    await flush();

    expect(state.reviewQuiz?.status).toBe("ready");
    expect(state.reviewQuiz?.run?.questions[0]?.id).toBe(4);
  });

  it("the Review run shows Retry on an empty reply", async () => {
    const { state, handlers } = quizHarness([{ ok: true, data: [] }]);

    handlers.onReviewQuiz?.();
    await flush();

    const run = state.reviewQuiz;
    if (run == null || handlers.quizRun === undefined) throw new Error("no review run");
    expect(renderReviewQuiz(run, handlers.quizRun).textContent).toContain(QUIZ_RETRY_LABEL);
  });
});

describe("quiz run in state", () => {
  it("picking a choice sends the answer request and the reply lands on the run in state, so a redraw keeps it", async () => {
    const { sendMessage, state, handlers } = quizHarness([
      { ok: true, data: [miniQuestion(1)] },
      { ok: true, data: answer },
    ]);

    handlers.trackDetail?.onQuiz?.();
    await flush();
    handlers.quizRun?.onChoose(0);
    // The pick is on the run in state while the answer is in flight.
    expect(state.reviewQuiz?.run?.phase).toEqual({ kind: "sending", choice: 0 });
    await flush();

    expect(sendMessage).toHaveBeenNthCalledWith(2, {
      type: "panel:miniQuizAnswer",
      questionId: 1,
      choice: 0,
    });
    const run = state.reviewQuiz?.run;
    expect(run?.phase.kind).toBe("answered");
    expect(run?.right).toBe(1);
    expect(run?.concepts).toEqual([{ id: 5, label: "SYN" }]);
  });

  it("Next after the answer moves the run in state to the result screen", async () => {
    const { state, handlers } = quizHarness([
      { ok: true, data: [miniQuestion(1)] },
      { ok: true, data: answer },
    ]);

    handlers.trackDetail?.onQuiz?.();
    await flush();
    handlers.quizRun?.onChoose(0);
    await flush();
    handlers.quizRun?.onNext();

    const run = state.reviewQuiz?.run;
    expect(run?.position).toBe(1);
    expect(run?.phase.kind).toBe("choosing");
  });

  it("an answer reply that arrives after Stop changes nothing", async () => {
    const reply = deferredReply();
    const { state, handlers } = quizHarness([
      { ok: true, data: [miniQuestion(1)] },
      reply.promise,
    ]);

    handlers.trackDetail?.onQuiz?.();
    await flush();
    handlers.quizRun?.onChoose(1);
    handlers.quizRun?.onStop();
    reply.resolve({ ok: true, data: answer });
    await flush();

    expect(state.reviewQuiz).toBeNull();
  });

  it("an answer reply that arrives after a new run started leaves the new run unchanged", async () => {
    const first = deferredReply();
    const { state, handlers } = quizHarness([
      { ok: true, data: [miniQuestion(1)] },
      first.promise,
      { ok: true, data: [miniQuestion(9)] },
    ]);

    handlers.onReviewQuiz?.();
    await flush();
    handlers.quizRun?.onChoose(0);
    handlers.onReviewQuiz?.();
    await flush();
    first.resolve({ ok: true, data: answer });
    await flush();

    expect(state.reviewQuiz?.status).toBe("ready");
    const run = state.reviewQuiz?.run;
    expect(run?.phase.kind).toBe("choosing");
    expect(run?.questions[0]?.id).toBe(9);
  });

  it("a second choice press while the answer is in flight sends one answer request", async () => {
    const reply = deferredReply();
    const { sendMessage, state, handlers } = quizHarness([
      { ok: true, data: [miniQuestion(1)] },
      reply.promise,
    ]);

    handlers.trackDetail?.onQuiz?.();
    await flush();
    handlers.quizRun?.onChoose(0);
    handlers.quizRun?.onChoose(1);

    const answerCalls = sendMessage.mock.calls.filter(
      (call) => call[0].type === "panel:miniQuizAnswer",
    );
    expect(answerCalls).toHaveLength(1);
    expect(state.reviewQuiz?.run?.phase).toEqual({ kind: "sending", choice: 0 });

    reply.resolve({ ok: true, data: answer });
    await flush();
    expect(state.reviewQuiz?.run?.phase.kind).toBe("answered");
  });

  it("two concepts marked before either reply both land on the run in state", async () => {
    const firstMark = deferredReply();
    const secondMark = deferredReply();
    const { state, handlers } = quizHarness([
      { ok: true, data: [miniQuestion(1), miniQuestion(2)] },
      { ok: true, data: answer },
      { ok: true, data: { ...answer, concept: { id: 6, label: "ACK" } } },
      firstMark.promise,
      secondMark.promise,
    ]);

    handlers.trackDetail?.onQuiz?.();
    await flush();
    handlers.quizRun?.onChoose(0);
    await flush();
    handlers.quizRun?.onNext();
    handlers.quizRun?.onChoose(0);
    await flush();
    handlers.quizRun?.onNext();
    handlers.quizRun?.onMarkKnown(5);
    handlers.quizRun?.onMarkKnown(6);
    firstMark.resolve({ ok: true });
    await flush();
    secondMark.resolve({ ok: true });
    await flush();

    expect(state.reviewQuiz?.run?.marks).toEqual({
      5: { kind: "marked" },
      6: { kind: "marked" },
    });
  });

  it("a failed answer send shows the study copy of the error and lets the pick be made again", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { sendMessage, state, handlers } = quizHarness([
      { ok: true, data: [miniQuestion(1)] },
      { ok: false, error: "boom" },
    ]);

    handlers.trackDetail?.onQuiz?.();
    await flush();
    handlers.quizRun?.onChoose(0);
    await flush();
    const expected = studyMessage(new Error("boom"));
    warn.mockRestore();

    expect(state.reviewQuiz?.run?.phase).toEqual({ kind: "failed", message: expected });
    expect(expected).not.toContain("boom");
    handlers.quizRun?.onChoose(1);
    expect(state.reviewQuiz?.run?.phase).toEqual({ kind: "sending", choice: 1 });
    expect(sendMessage.mock.calls.filter((call) => call[0].type === "panel:miniQuizAnswer")).toHaveLength(2);
  });
});
