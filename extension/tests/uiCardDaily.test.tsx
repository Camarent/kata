import { describe, expect, it, vi } from "vitest";
import { mountPreactRoot } from "../src/ui/jsx/mount";
import { CardDaily, type DailyApi } from "../src/ui/card/cardDaily";
import {
  CardMain,
  type CardMainActions,
  type CardMainState,
} from "../src/ui/card/cardMain";
import {
  CardAssistant,
  type AssistantApi,
} from "../src/ui/card/cardAssistant";
import { userMessage } from "../src/ui/userMessage";
import { mountCardHost } from "../src/cardHost";
import { OVERLAY_HOST_ID } from "../src/ui/overlay/shadowHost";
import type {
  StudyDailyAnswerOut,
  StudyDailyOut,
} from "../src/coreClientStudyFront";

const NOOP = (): void => undefined;

/** Flushes pending Preact renders and resolved promises. */
const flush = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

function item(
  pointId: number,
  kind: StudyDailyOut["items"][number]["kind"],
  question: string,
): StudyDailyOut["items"][number] {
  return {
    concept_id: 1,
    kind,
    point_id: pointId,
    qtype: "recall",
    question_text: question,
  };
}

const ITEMS: StudyDailyOut["items"] = [
  item(10, "review", "What is a cache?"),
  item(11, "new", "What is an index?"),
];

function graded(quote: string): StudyDailyAnswerOut {
  return {
    ask_id: null,
    attempt_id: 1,
    quote,
    status: "graded",
    verdict: "correct",
  };
}

function fakeApi(items: StudyDailyOut["items"]): {
  api: DailyApi;
  getDaily: ReturnType<typeof vi.fn>;
  answer: ReturnType<typeof vi.fn>;
} {
  const getDaily = vi.fn(async (): Promise<StudyDailyOut> => ({ items }));
  const answer = vi.fn(async () => graded("Entries leave when full."));
  return {
    api: { getStudyDaily: getDaily, answerStudyDailyItem: answer },
    getDaily,
    answer,
  };
}

function clickButton(root: ParentNode, label: string): void {
  const found = [...root.querySelectorAll("button")].find(
    (b) => b.textContent === label,
  );
  if (!found) throw new Error(`no button ${label}`);
  found.click();
}

function typeAnswer(root: ParentNode, text: string): void {
  const input = root.querySelector("input.study-turn-answer");
  if (!(input instanceof HTMLInputElement)) throw new Error("no answer input");
  input.value = text;
  input.dispatchEvent(new Event("input"));
}

/** Types an answer and lets the re-render settle before the check button is clicked. */
async function answerWith(root: ParentNode, text: string): Promise<void> {
  typeAnswer(root, text);
  await flush();
  clickButton(root, "Check answer");
  await flush();
}

/** Mounts the screen and waits until the session has loaded (its effect runs after the paint). */
async function mountDaily(api: DailyApi): Promise<HTMLElement> {
  const root = mountPreactRoot(CardDaily, { api, onBack: NOOP });
  await vi.waitFor(() => {
    if (root.querySelector(".daily-status") !== null) throw new Error("still loading");
  });
  await flush();
  return root;
}

describe("the daily session", () => {
  it("runs the items in order, one at a time", async () => {
    const { api } = fakeApi(ITEMS);
    const root = await mountDaily(api);
    expect(root.querySelector(".question")?.textContent).toBe("What is a cache?");
  });

  it("posts an answer to the daily answer method and shows the quote", async () => {
    const { api, answer } = fakeApi(ITEMS);
    const root = await mountDaily(api);
    await answerWith(root, "a store");
    expect(answer).toHaveBeenCalledWith(10, { answer: "a store" });
    expect(root.querySelector(".study-turn-verdict")?.textContent).toBe("correct");
    expect(root.textContent).toContain("Entries leave when full.");
  });

  it("moves to the next item after a graded answer, then shows the done state", async () => {
    const { api } = fakeApi(ITEMS);
    const root = await mountDaily(api);
    await answerWith(root, "a store");
    clickButton(root, "Next");
    await flush();
    expect(root.querySelector(".question")?.textContent).toBe("What is an index?");
    await answerWith(root, "a list");
    clickButton(root, "Next");
    await flush();
    expect(root.querySelector(".daily-done")?.textContent).toBe(
      "Done for today. Well done.",
    );
  });

  it("keeps the item when the answer reply is pending: no verdict, no quote, no Next", async () => {
    const { api, answer } = fakeApi(ITEMS);
    answer.mockResolvedValueOnce({
      ask_id: null,
      attempt_id: 1,
      quote: "Entries leave when full.",
      status: "pending",
      verdict: null,
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const root = await mountDaily(api);
      await answerWith(root, "a store");
      expect(root.querySelector(".study-turn-verdict")).toBeNull();
      expect(root.textContent).not.toContain("Entries leave when full.");
      expect(root.querySelector(".study-turn-next")).toBeNull();
      expect(root.querySelector(".question")?.textContent).toBe("What is a cache?");
    } finally {
      warn.mockRestore();
    }
  });

  it("shows the rest text on an empty day", async () => {
    const { api } = fakeApi([]);
    const root = await mountDaily(api);
    expect(root.querySelector(".daily-rest")?.textContent).toBe(
      "Nothing is due today. Rest.",
    );
  });

  it("shows the error text when the session cannot load", async () => {
    const api: DailyApi = {
      getStudyDaily: async () => {
        throw new Error("core is down");
      },
      answerStudyDailyItem: async () => graded(""),
    };
    const root = await mountDaily(api);
    expect(root.querySelector(".daily-error")?.textContent).toBe(
      userMessage(new Error("core is down")),
    );
  });

  it("shows a cold item the same as the others, with no extra label", async () => {
    const cold = fakeApi([item(20, "cold", "What is a cache?")]);
    const review = fakeApi([item(20, "review", "What is a cache?")]);
    const coldRoot = await mountDaily(cold.api);
    const reviewRoot = await mountDaily(review.api);
    expect(coldRoot.textContent).toBe(reviewRoot.textContent);
  });
});

const MAIN_STATE: CardMainState = {
  counts: null,
  topGaps: [],
  serverDown: false,
  focusOn: false,
  examOn: false,
  dailyCount: 2,
};

const MAIN_ACTIONS: CardMainActions = {
  onScan: NOOP,
  onSummary: NOOP,
  onQuiz: NOOP,
  onFocus: NOOP,
  onAssistant: NOOP,
  onExamToggle: NOOP,
  onOpenPanel: NOOP,
  onCollapse: NOOP,
};

describe("the daily entry points", () => {
  it("the daily line shows the item count and opens the session", () => {
    const onDaily = vi.fn();
    const root = mountPreactRoot(CardMain, {
      state: MAIN_STATE,
      actions: { ...MAIN_ACTIONS, onDaily },
    });
    const line = root.querySelector(".daily-line");
    expect(line?.textContent).toBe("Today's five minutes: 2");
    if (!(line instanceof HTMLButtonElement)) throw new Error("no daily line");
    line.click();
    expect(onDaily).toHaveBeenCalledTimes(1);
  });

  it("Today's five minutes in the assistant mounts the session, not a turn post", async () => {
    const { api } = fakeApi(ITEMS);
    const post = vi.fn();
    const assistant: AssistantApi = {
      startStudyAssistant: vi.fn(),
      postStudyAssistantTurn: post,
    };
    const root = mountPreactRoot(CardAssistant, {
      api: assistant,
      context: () => ({ pageUrl: "https://example.test/", pageTitle: "t", selection: "" }),
      daily: api,
      onBack: NOOP,
    });
    clickButton(root, "Today's five minutes");
    await vi.waitFor(() => {
      if (root.querySelector(".card-daily .question") === null) throw new Error("not yet");
    });
    expect(post).not.toHaveBeenCalled();
    expect(root.querySelector(".card-daily .question")?.textContent).toBe("What is a cache?");
  });
});

describe("the card host wires the daily session into the assistant", () => {
  it("Today's five minutes in the real card mounts the session, not a turn post", async () => {
    const { api } = fakeApi(ITEMS);
    const post = vi.fn(async () => ({ id: 1, mode: "study", page_title: "", page_url: "", turns: [] }));
    const runtime = { sendMessage: vi.fn(() => Promise.resolve({ ok: true, data: null })) };
    const cards = mountCardHost(document, runtime as never, {
      daily: api,
      assistant: { startStudyAssistant: vi.fn(), postStudyAssistantTurn: post },
    });
    try {
      cards.open();
      const shadow = cards.shadow;
      const assistantButton = shadow.querySelector<HTMLButtonElement>(".assistant");
      if (assistantButton === null) throw new Error("no assistant button");
      assistantButton.click();
      await flush();
      clickButton(shadow, "Today's five minutes");
      await vi.waitFor(() => {
        if (shadow.querySelector(".card-daily .question") === null) throw new Error("not yet");
      });
      expect(post).not.toHaveBeenCalled();
      expect(shadow.querySelector(".card-daily .question")?.textContent).toBe("What is a cache?");
    } finally {
      cards.dispose();
      document.getElementById(OVERLAY_HOST_ID)?.remove();
    }
  });
});
