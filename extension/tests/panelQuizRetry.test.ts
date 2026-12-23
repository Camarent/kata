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
import { REVIEW_QUIZ_EMPTY } from "../src/ui/strings";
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
  const sendMessage = vi.fn(() => {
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

describe("track quiz", () => {
  it("pressing Quiz this track sends the mini quiz request and shows its questions", async () => {
    const { sendMessage, state, handlers } = quizHarness([
      { ok: true, data: [miniQuestion(1)] },
    ]);

    handlers.trackDetail?.onQuiz?.();
    await flush();

    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:miniQuiz" });
    expect(state.reviewQuiz?.status).toBe("ready");
    expect(trackScreenText(state, handlers)).toContain("Question 1?");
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
  it("leaving the Review tab during its quiz clears the run, so no loading quiz stays", async () => {
    const { state, handlers } = quizHarness([{ ok: true, data: [miniQuestion(1)] }]);

    handlers.onReviewQuiz?.();
    await flush();
    await handlers.onTab("scan");

    expect(state.reviewQuiz).toBeNull();
    expect(state.tab).toBe("scan");
  });
});

describe("quiz run retry", () => {
  it("an empty reply shows the no-questions line with Retry", async () => {
    const { state, handlers } = quizHarness([{ ok: true, data: [] }]);

    handlers.trackDetail?.onQuiz?.();
    await flush();

    expect(state.reviewQuiz?.status).toBe("empty");
    const text = trackScreenText(state, handlers);
    expect(text).toContain(REVIEW_QUIZ_EMPTY);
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
    expect(state.reviewQuiz?.questions[0]?.id).toBe(4);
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
