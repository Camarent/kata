import { render, type ComponentType } from "preact";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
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
import { studyMessage } from "../src/ui/userMessage";
import { mountCardHost } from "../src/cardHost";
import { OVERLAY_HOST_ID } from "../src/ui/overlay/shadowHost";
import type {
  StudyDailyAnswerOut,
  StudyDailyOut,
} from "../src/coreClientStudyFront";
import type { StudyGradeOut } from "../src/coreClientStudy";
import { GRADE_READ_LIMIT } from "../src/ui/gradeWait";
import { mountFloatingUi } from "../src/content";
import { loadReminderState } from "../src/reminder";
import type { StorageArea } from "../src/tokenStore";

const NOOP = (): void => undefined;

/** Flushes pending Preact renders and resolved promises. */
const flush = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

/** The grade wait's delay for these tests: resolves at once, so no test waits on a real timer. */
const NO_WAIT = (): Promise<void> => Promise.resolve();

/**
 * Hosts of the roots this file mounts, unmounted after each test. Preact's hook effects schedule a 100 ms
 * timer that unmounting does not clear; if it fires after jsdom tears the environment down it reads
 * cancelAnimationFrame, which is gone (ReferenceError). AFTER_PAINT_MS outlasts that timer.
 */
const mountedHosts: HTMLElement[] = [];
const AFTER_PAINT_MS = 150;

function mountRoot<TProps extends object>(component: ComponentType<TProps>, props: TProps): HTMLElement {
  const root = mountPreactRoot(component, props);
  if (root.parentElement !== null) mountedHosts.push(root.parentElement);
  return root;
}

afterEach(() => {
  for (const host of mountedHosts.splice(0)) render(null, host);
});

afterAll(() => new Promise((resolve) => setTimeout(resolve, AFTER_PAINT_MS)));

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

function pending(askId: number): StudyDailyAnswerOut {
  return { ask_id: askId, attempt_id: null, quote: "", status: "pending", verdict: null };
}

function gradeOf(status: StudyGradeOut["status"], verdict: StudyGradeOut["verdict"] = null): StudyGradeOut {
  return { ask_id: 5, quote: "Entries leave when full.", status, verdict };
}

function fakeApi(items: StudyDailyOut["items"]): {
  api: DailyApi;
  getDaily: ReturnType<typeof vi.fn>;
  answer: ReturnType<typeof vi.fn>;
  readGrade: ReturnType<typeof vi.fn>;
} {
  const getDaily = vi.fn(async (): Promise<StudyDailyOut> => ({ items }));
  const answer = vi.fn(async () => graded("Entries leave when full."));
  const readGrade = vi.fn(async () => gradeOf("graded", "correct"));
  return {
    api: { getStudyDaily: getDaily, answerStudyDailyItem: answer, getStudyGrade: readGrade },
    getDaily,
    answer,
    readGrade,
  };
}

function clickButton(root: ParentNode, label: string): void {
  const found = [...root.querySelectorAll("button")].find(
    (b) => b.textContent === label,
  );
  if (!found) throw new Error(`no button ${label}`);
  found.click();
}

/** Storage fake: a plain map behind the StorageArea methods, for the reminder state the card start writes. */
function memoryArea(): StorageArea {
  const items = new Map<string, unknown>();
  return {
    async get(key) {
      return items.has(key) ? { [key]: items.get(key) } : {};
    },
    async set(values) {
      for (const [key, value] of Object.entries(values)) items.set(key, value);
    },
    async remove(key) {
      items.delete(key);
    },
  };
}

/** The page's runtime: today's session answers with ITEMS, every other message with no data. */
function cardRuntime(): { sendMessage(message: unknown): Promise<unknown> } {
  return {
    async sendMessage(message: unknown) {
      const type = (message as { type?: string }).type;
      return type === "panel:studyDaily" ? { ok: true, data: { items: ITEMS } } : { ok: true, data: null };
    },
  };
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
  const root = mountRoot(CardDaily, { api, onBack: NOOP, delay: NO_WAIT });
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

  it("waits for a pending answer, then shows the verdict and quote, and Next goes on", async () => {
    const { api, answer, readGrade } = fakeApi(ITEMS);
    answer.mockResolvedValueOnce(pending(5));
    let releaseGrade: (grade: StudyGradeOut) => void = () => undefined;
    readGrade
      .mockResolvedValueOnce(gradeOf("pending"))
      .mockImplementationOnce(() => new Promise<StudyGradeOut>((resolve) => { releaseGrade = resolve; }));
    const root = await mountDaily(api);
    await answerWith(root, "a store");
    await vi.waitFor(() => {
      if (readGrade.mock.calls.length < 2) throw new Error("second read not started");
    });
    expect(root.querySelector(".study-turn-status")?.textContent).toBe("Checking...");
    releaseGrade(gradeOf("graded", "partial"));
    await vi.waitFor(() => {
      if (root.querySelector(".study-turn-verdict") === null) throw new Error("not graded yet");
    });
    expect(readGrade).toHaveBeenCalledTimes(2);
    expect(root.querySelector(".study-turn-verdict")?.textContent).toBe("partial");
    expect(root.textContent).toContain("Entries leave when full.");
    clickButton(root, "Next");
    await flush();
    expect(root.querySelector(".question")?.textContent).toBe("What is an index?");
  });

  it("at the read limit says the answer is saved; Check again reads the grade without sending the answer again", async () => {
    const { api, answer, readGrade } = fakeApi(ITEMS);
    answer.mockResolvedValueOnce(pending(5));
    readGrade.mockResolvedValue(gradeOf("pending"));
    const root = await mountDaily(api);
    await answerWith(root, "a store");
    await vi.waitFor(() => {
      if (root.textContent?.includes("Your answer is saved") !== true) throw new Error("not at limit");
    });
    expect(readGrade).toHaveBeenCalledTimes(GRADE_READ_LIMIT);
    expect(root.querySelector(".study-turn-verdict")).toBeNull();
    readGrade.mockResolvedValueOnce(gradeOf("graded", "correct"));
    clickButton(root, "Check again");
    await vi.waitFor(() => {
      if (root.querySelector(".study-turn-verdict") === null) throw new Error("not graded yet");
    });
    expect(answer).toHaveBeenCalledTimes(1);
    expect(root.querySelector(".study-turn-verdict")?.textContent).toBe("correct");
    clickButton(root, "Next");
    await flush();
    expect(root.querySelector(".question")?.textContent).toBe("What is an index?");
  });

  it("at the read limit, Check answer does not send the saved answer again", async () => {
    const { api, answer, readGrade } = fakeApi(ITEMS);
    answer.mockResolvedValueOnce(pending(5));
    readGrade.mockResolvedValue(gradeOf("pending"));
    const root = await mountDaily(api);
    await answerWith(root, "a store");
    await vi.waitFor(() => {
      if (root.textContent?.includes("Your answer is saved") !== true) throw new Error("not at limit");
    });
    clickButton(root, "Check answer");
    await flush();
    expect(answer).toHaveBeenCalledTimes(1);
    expect(root.textContent).toContain("Your answer is saved");
  });

  it("at the read limit, Next moves on and the item counts as still waiting", async () => {
    const { api, answer, readGrade } = fakeApi(ITEMS);
    answer.mockResolvedValueOnce(pending(5));
    readGrade.mockResolvedValue(gradeOf("pending"));
    const root = await mountDaily(api);
    await answerWith(root, "a store");
    await vi.waitFor(() => {
      if (root.textContent?.includes("Your answer is saved") !== true) throw new Error("not at limit");
    });
    clickButton(root, "Next");
    await flush();
    expect(root.querySelector(".question")?.textContent).toBe("What is an index?");
  });

  it("a Check again read that fails shows the study notice and keeps the item waiting", async () => {
    const { api, answer, readGrade } = fakeApi(ITEMS);
    answer.mockResolvedValueOnce(pending(5));
    readGrade.mockResolvedValue(gradeOf("pending"));
    const root = await mountDaily(api);
    await answerWith(root, "a store");
    await vi.waitFor(() => {
      if (root.textContent?.includes("Your answer is saved") !== true) throw new Error("not at limit");
    });
    const failure = new Error("network down");
    readGrade.mockRejectedValueOnce(failure);
    clickButton(root, "Check again");
    await vi.waitFor(() => {
      if (root.textContent?.includes(studyMessage(failure)) !== true) throw new Error("no notice");
    });
    expect(root.textContent).toContain("Your answer is saved");
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it("a grade read that fails during the wait keeps the answer saved and Check again reads it", async () => {
    const { api, answer, readGrade } = fakeApi(ITEMS);
    answer.mockResolvedValueOnce(pending(5));
    const failure = new Error("core is down");
    readGrade
      .mockResolvedValueOnce(gradeOf("pending"))
      .mockRejectedValueOnce(failure);
    const root = await mountDaily(api);
    await answerWith(root, "a store");
    await vi.waitFor(() => {
      if (root.textContent?.includes("Your answer is saved") !== true) throw new Error("not saved");
    });
    expect(root.textContent).toContain(studyMessage(failure));
    readGrade.mockResolvedValueOnce(gradeOf("graded", "correct"));
    clickButton(root, "Check again");
    await vi.waitFor(() => {
      if (root.querySelector(".study-turn-verdict") === null) throw new Error("not graded yet");
    });
    expect(answer).toHaveBeenCalledTimes(1);
    expect(root.querySelector(".study-turn-verdict")?.textContent).toBe("correct");
  });

  it("a failed grade says so and lets the person answer the item again", async () => {
    const { api, answer, readGrade } = fakeApi(ITEMS);
    answer.mockResolvedValueOnce(pending(5));
    readGrade.mockResolvedValueOnce(gradeOf("failed"));
    const root = await mountDaily(api);
    await answerWith(root, "a store");
    await vi.waitFor(() => {
      if (root.textContent?.includes("could not be graded") !== true) throw new Error("no notice");
    });
    expect(root.querySelector(".study-turn-next")).toBeNull();
    expect(root.querySelector(".question")?.textContent).toBe("What is a cache?");
    await answerWith(root, "a store again");
    expect(answer).toHaveBeenCalledTimes(2);
    expect(root.querySelector(".study-turn-verdict")?.textContent).toBe("correct");
  });

  it("after the last item shows the result line: each verdict count and the answers still waiting", async () => {
    const { api, answer, readGrade } = fakeApi(ITEMS);
    answer.mockResolvedValueOnce(pending(5));
    readGrade.mockResolvedValue(gradeOf("pending"));
    const root = await mountDaily(api);
    await answerWith(root, "a store");
    await vi.waitFor(() => {
      if (root.textContent?.includes("Your answer is saved") !== true) throw new Error("not at limit");
    });
    clickButton(root, "Next");
    await flush();
    await answerWith(root, "a list");
    clickButton(root, "Next");
    await flush();
    expect(root.querySelector(".daily-done")?.textContent).toBe("Done for today. Well done.");
    expect(root.querySelector(".daily-results")?.textContent).toBe(
      "Results: correct 1, partial 0, wrong 0, skipped 0. Still waiting: 1.",
    );
  });

  it("shows the rest text on an empty day", async () => {
    const { api } = fakeApi([]);
    const root = await mountDaily(api);
    expect(root.querySelector(".daily-rest")?.textContent).toBe(
      "Nothing is due today. Rest.",
    );
  });

  it("shows the next step text instead of the rest text on a day with no items", async () => {
    const nextStep = { kind: "add_source" as const, goal_name: "Algebra", concept_id: null, concept_name: null };
    const base = fakeApi([]).api;
    const api: DailyApi = { ...base, getStudyDaily: vi.fn(async (): Promise<StudyDailyOut> => ({ items: [], next_step: nextStep })) };
    const root = await mountDaily(api);
    expect(root.querySelector(".daily-rest")?.textContent).toBe("Next step: add a source to Algebra.");
    expect(root.querySelector(".daily-session")).toBeNull();
  });

  it("shows the lesson step text through nextStepCopy on a day with no items", async () => {
    const nextStep = {
      kind: "lesson" as const,
      goal_name: "Algebra",
      concept_id: null,
      concept_name: null,
      course_id: 7,
      lesson_id: 11,
      lesson_title: "Eigenvalues",
    };
    const base = fakeApi([]).api;
    const api: DailyApi = { ...base, getStudyDaily: vi.fn(async (): Promise<StudyDailyOut> => ({ items: [], next_step: nextStep })) };
    const root = await mountDaily(api);
    expect(root.querySelector(".daily-rest")?.textContent).toBe("Next step: lesson Eigenvalues for Algebra.");
  });

  it("shows the error text when the session cannot load", async () => {
    const api: DailyApi = {
      getStudyDaily: async () => {
        throw new Error("core is down");
      },
      answerStudyDailyItem: async () => graded(""),
      getStudyGrade: async () => gradeOf("graded", "correct"),
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const root = await mountDaily(api);
      expect(root.querySelector(".daily-error")?.textContent).toBe(
        studyMessage(new Error("core is down")),
      );
    } finally {
      warn.mockRestore();
    }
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
    const root = mountRoot(CardMain, {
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
    const root = mountRoot(CardAssistant, {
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

  it("the main card's daily line starts the session and runs onDailyStart", async () => {
    const { api } = fakeApi(ITEMS);
    const onDailyStart = vi.fn();
    const runtime = { sendMessage: vi.fn(() => Promise.resolve({ ok: true, data: null })) };
    const cards = mountCardHost(document, runtime as never, { daily: api, onDailyStart });
    try {
      cards.open();
      const shadow = cards.shadow;
      await vi.waitFor(() => {
        if (shadow.querySelector(".daily-line") === null) throw new Error("not yet");
      });
      const line = shadow.querySelector<HTMLButtonElement>(".daily-line");
      if (line === null) throw new Error("no daily line");
      line.click();
      await vi.waitFor(() => {
        if (shadow.querySelector(".card-daily .question") === null) throw new Error("not yet");
      });
      expect(onDailyStart).toHaveBeenCalledTimes(1);
    } finally {
      cards.dispose();
      document.getElementById(OVERLAY_HOST_ID)?.remove();
    }
  });

  it("Today's five minutes in the assistant runs onDailyStart once", async () => {
    const { api } = fakeApi(ITEMS);
    const onDailyStart = vi.fn();
    const runtime = { sendMessage: vi.fn(() => Promise.resolve({ ok: true, data: null })) };
    const cards = mountCardHost(document, runtime as never, {
      daily: api,
      onDailyStart,
      assistant: { startStudyAssistant: vi.fn(), postStudyAssistantTurn: vi.fn() },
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
      expect(onDailyStart).toHaveBeenCalledTimes(1);
    } finally {
      cards.dispose();
      document.getElementById(OVERLAY_HOST_ID)?.remove();
    }
  });

  it("the main card's daily line marks the reminder acted at the current time", async () => {
    document.body.innerHTML = "";
    const storage = memoryArea();
    const now = 1_700_000_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const ui = await mountFloatingUi(document, storage, cardRuntime());
    try {
      ui.pin.element.querySelector<HTMLButtonElement>(".pinwrap .pinbtn")?.click();
      await vi.waitFor(() => {
        if (ui.cards.shadow.querySelector(".daily-line") === null) throw new Error("not yet");
      });
      ui.cards.shadow.querySelector<HTMLButtonElement>(".daily-line")?.click();
      await vi.waitFor(async () => {
        expect((await loadReminderState(storage)).lastActedAt).toBe(now);
      });
    } finally {
      clock.mockRestore();
      ui.dispose();
    }
  });

  it("Today's five minutes in the assistant marks the reminder acted at the current time", async () => {
    document.body.innerHTML = "";
    const storage = memoryArea();
    const now = 1_700_000_000_100;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const ui = await mountFloatingUi(document, storage, cardRuntime());
    try {
      ui.pin.element.querySelector<HTMLButtonElement>(".pinwrap .pinbtn")?.click();
      await flush();
      const shadow = ui.cards.shadow;
      shadow.querySelector<HTMLButtonElement>(".assistant")?.click();
      await flush();
      clickButton(shadow, "Today's five minutes");
      await vi.waitFor(async () => {
        expect((await loadReminderState(storage)).lastActedAt).toBe(now);
      });
    } finally {
      clock.mockRestore();
      ui.dispose();
    }
  });
});
