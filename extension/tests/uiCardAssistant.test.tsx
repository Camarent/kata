import { render } from "preact";
import { describe, expect, it, vi } from "vitest";
import { mountPreact, mountPreactRoot } from "../src/ui/jsx/mount";
import { CardMain, type CardMainState } from "../src/ui/card/cardMain";
import {
  CardAssistant,
  type AssistantApi,
  type AssistantPageContext,
} from "../src/ui/card/cardAssistant";
import { assistantApi } from "../src/cardRequests";
import { mountCardHost, type CardRuntime } from "../src/cardHost";
import type { StudyConversationOut } from "../src/coreClientStudyFront";
import { studyMessage } from "../src/ui/userMessage";
import type { GraphConceptOut } from "../src/coreClientGraph";
import type { StudyQuizOut } from "../src/coreClientStudy";
import { studyConceptId, type StudyConceptId } from "../src/studyConceptId";

/** A matched study concept id, as the core returns it. */
function studyId(id: number): StudyConceptId {
  return studyConceptId(id);
}

const PAGE: AssistantPageContext = {
  pageUrl: "https://example.test/cache",
  pageTitle: "Cache notes",
  selection: "entries leave when full",
};

const CONVERSATION: StudyConversationOut = {
  id: 7,
  mode: "assistant",
  page_title: PAGE.pageTitle,
  page_url: PAGE.pageUrl,
  turns: [
    {
      ask_id: null,
      id: 1,
      ref_id: null,
      ref_kind: null,
      role: "user",
      selection: "",
      text: "why?",
    },
    {
      ask_id: null,
      id: 2,
      ref_id: null,
      ref_kind: null,
      role: "kata",
      selection: "",
      text: "Because it is full.",
    },
  ],
};

/** The quiz the Quiz me turn references (quiz id 3): one question at position 0. */
const QUIZ: StudyQuizOut = {
  id: 3,
  items: [
    {
      attempt_id: null,
      point_id: 1,
      pos: 0,
      qtype: "recall",
      question_text: "What is conduction?",
    },
  ],
};

/** Flushes pending Preact renders and resolved promises. */
const flush = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

/** Fake-timer settle: runs the due microtasks and renders, without waiting on a real timer. */
const settleFake = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};

/** The explain-back poll of the screen: one wait per read, and the read count before the check gives up. */
const POLL_MS = 1000;
const POLL_LIMIT = 60;

/** Types one explanation into the explain-back box and submits it; `settle` waits for the renders and the check. */
async function submitExplanation(
  root: ParentNode,
  text: string,
  settle: () => Promise<void> = flush,
): Promise<void> {
  const answer = root.querySelector<HTMLTextAreaElement>(".study-turn-answer");
  if (!answer) throw new Error("no explain-back answer box");
  answer.value = text;
  answer.dispatchEvent(new Event("input"));
  await settle();
  root.querySelector<HTMLButtonElement>(".study-turn-submit")?.click();
  await settle();
}

const CONDUCTION_QUESTION = "How does conduction move heat?";
const CONVECTION_QUESTION = "How does convection move heat?";
/** The concept of the explain-back check: its two points are the ids the check's covered and missed name. */
const CONCEPT: GraphConceptOut = {
  contexts: [],
  edges: [],
  id: 9,
  name: "heat",
  trust: "high",
  points: [
    {
      id: 1,
      question: CONDUCTION_QUESTION,
      answer: "Heat passes through solids",
      claim_source: null,
      priority: "core",
      private: false,
      qtype: "fact",
      quote: "",
      trust: "high",
    },
    {
      id: 2,
      question: CONVECTION_QUESTION,
      answer: "Heat moves with fluid flow",
      claim_source: null,
      priority: "core",
      private: false,
      qtype: "fact",
      quote: "",
      trust: "high",
    },
  ],
};

function fakeApi(): {
  api: AssistantApi;
  start: ReturnType<typeof vi.fn>;
  post: ReturnType<typeof vi.fn>;
} {
  const start = vi.fn(async () => CONVERSATION);
  const post = vi.fn(async () => CONVERSATION);
  return {
    api: { startStudyAssistant: start, postStudyAssistantTurn: post },
    start,
    post,
  };
}

function clickButton(root: ParentNode, label: string): void {
  const found = [...root.querySelectorAll("button")].find(
    (b) => b.textContent === label,
  );
  if (!found) throw new Error(`no button ${label}`);
  found.click();
}

function typeFreeText(root: HTMLElement, text: string): void {
  const input = root.querySelector<HTMLInputElement>(
    ".assistant-free-text input",
  );
  if (!input) throw new Error("no free text box");
  input.value = text;
  input.dispatchEvent(new Event("input"));
}

const MAIN_STATE: CardMainState = {
  counts: null,
  topGaps: [],
  serverDown: false,
  focusOn: false,
  examOn: false,
};

const NOOP = (): void => undefined;
const MAIN_ACTIONS = {
  onScan: NOOP,
  onSummary: NOOP,
  onQuiz: NOOP,
  onFocus: NOOP,
  onAssistant: NOOP,
  onExamToggle: NOOP,
  onOpenPanel: NOOP,
  onCollapse: NOOP,
};

describe("card menu entry", () => {
  it("opens the assistant screen from the main card", () => {
    const onAssistant = vi.fn();
    const root = mountPreactRoot(CardMain, {
      state: MAIN_STATE,
      actions: { ...MAIN_ACTIONS, onAssistant },
    });
    clickButton(root, "Ask kata");
    expect(onAssistant).toHaveBeenCalledTimes(1);
  });

  it("the card host draws the assistant screen in its shadow root and calls the given api", async () => {
    const { api, start } = fakeApi();
    const runtime: CardRuntime = {
      sendMessage: vi.fn(() => Promise.resolve({ ok: true, data: null })),
    };
    const cards = mountCardHost(document, runtime, { assistant: api });
    try {
      cards.open();
      clickButton(cards.shadow, "Ask kata");
      expect(cards.shadow.querySelector(".card-assistant")).not.toBeNull();
      clickButton(cards.shadow, "Calibrate");
      await flush();
      expect(start).toHaveBeenCalledTimes(1);
    } finally {
      cards.dispose();
    }
  });
});

describe("assistant api over the background", () => {
  it("sends the start and turn panel messages and returns the conversation", async () => {
    const sendMessage = vi.fn(async () => ({ ok: true, data: CONVERSATION }));
    const api = assistantApi({ sendMessage });
    expect(
      await api.startStudyAssistant({
        mode: "assistant",
        page_url: PAGE.pageUrl,
        page_title: PAGE.pageTitle,
      }),
    ).toEqual(CONVERSATION);
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: "panel:studyAssistantStart",
      input: {
        mode: "assistant",
        page_url: PAGE.pageUrl,
        page_title: PAGE.pageTitle,
      },
    });
    await api.postStudyAssistantTurn(7, {
      text: "why?",
      page_url: PAGE.pageUrl,
      selection: "",
    });
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: "panel:studyAssistantTurn",
      conversationId: 7,
      input: { text: "why?", page_url: PAGE.pageUrl, selection: "" },
    });
  });

  it("sends the read panel message and returns the conversation", async () => {
    const sendMessage = vi.fn(async () => ({ ok: true, data: CONVERSATION }));
    const api = assistantApi({ sendMessage });
    expect(await api.getStudyAssistant?.(7)).toEqual(CONVERSATION);
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: "panel:studyAssistantRead",
      conversationId: 7,
    });
  });

  it("throws the background's error text when the reply is a refusal", async () => {
    const api = assistantApi({
      sendMessage: async () => ({ ok: false, error: "signed out" }),
    });
    await expect(
      api.postStudyAssistantTurn(7, {
        button: "quiz",
        page_url: PAGE.pageUrl,
        selection: "",
      }),
    ).rejects.toThrow("signed out");
  });
});

/** Ask kata: the user turn of the ask carries ask id 5; its kata answer comes later with the same ask id. */
const ASK_ID = 5;
const ASK_POLL_MS = 1000;
const ASK_POLL_LIMIT = 30;
const ASKED: StudyConversationOut = {
  ...CONVERSATION,
  turns: [
    ...CONVERSATION.turns,
    {
      ask_id: ASK_ID,
      id: 3,
      ref_id: null,
      ref_kind: null,
      role: "user",
      selection: "",
      text: "What is a cache?",
    },
  ],
};
const ANSWERED: StudyConversationOut = {
  ...ASKED,
  turns: [
    ...ASKED.turns,
    {
      ask_id: ASK_ID,
      id: 4,
      ref_id: null,
      ref_kind: null,
      role: "kata",
      selection: "",
      text: "A cache keeps recent entries.",
    },
  ],
};

/** An api whose conversation read answers ASKED until `answered.yes` is set, then ANSWERED. */
function askApi(answered: { yes: boolean }): {
  api: AssistantApi;
  read: ReturnType<typeof vi.fn>;
} {
  const read = vi.fn(async () => (answered.yes ? ANSWERED : ASKED));
  return {
    api: {
      startStudyAssistant: vi.fn(async () => CONVERSATION),
      postStudyAssistantTurn: vi.fn(async () => ASKED),
      getStudyAssistant: read,
    },
    read,
  };
}

describe("CardAssistant Ask kata", () => {
  it("shows the kata answer after the second read of the conversation", async () => {
    vi.useFakeTimers();
    try {
      const answered = { yes: false };
      const { api, read } = askApi(answered);
      const root = mountPreactRoot(CardAssistant, {
        api,
        context: () => PAGE,
        onBack: NOOP,
      });
      typeFreeText(root, "What is a cache?");
      await settleFake();
      clickButton(root, "Send");
      await settleFake();
      expect(read).toHaveBeenCalledTimes(1);
      expect(root.textContent).not.toContain("A cache keeps recent entries.");
      answered.yes = true;
      await vi.advanceTimersByTimeAsync(ASK_POLL_MS);
      expect(read).toHaveBeenCalledTimes(2);
      expect(root.textContent).toContain("A cache keeps recent entries.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("after the poll limit shows a pending message with Retry, and Retry reads again", async () => {
    vi.useFakeTimers();
    try {
      const answered = { yes: false };
      const { api, read } = askApi(answered);
      const root = mountPreactRoot(CardAssistant, {
        api,
        context: () => PAGE,
        onBack: NOOP,
      });
      typeFreeText(root, "What is a cache?");
      await settleFake();
      clickButton(root, "Send");
      await vi.advanceTimersByTimeAsync(ASK_POLL_MS * ASK_POLL_LIMIT);
      expect(read).toHaveBeenCalledTimes(ASK_POLL_LIMIT);
      expect(root.textContent).toContain("Kata has not answered yet.");
      answered.yes = true;
      clickButton(root, "Retry");
      await settleFake();
      expect(read).toHaveBeenCalledTimes(ASK_POLL_LIMIT + 1);
      expect(root.textContent).toContain("A cache keeps recent entries.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("Back stops the poll of the old ask", async () => {
    vi.useFakeTimers();
    try {
      const { api, read } = askApi({ yes: false });
      const root = mountPreactRoot(CardAssistant, {
        api,
        context: () => PAGE,
        onBack: NOOP,
      });
      typeFreeText(root, "What is a cache?");
      await settleFake();
      clickButton(root, "Send");
      await settleFake();
      clickButton(root, "Back");
      await vi.advanceTimersByTimeAsync(ASK_POLL_MS * 5);
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a removed screen stops the poll of its ask", async () => {
    vi.useFakeTimers();
    try {
      const { api, read } = askApi({ yes: false });
      const host = mountPreact(CardAssistant, {
        api,
        context: () => PAGE,
        onBack: NOOP,
      });
      typeFreeText(host, "What is a cache?");
      await settleFake();
      clickButton(host, "Send");
      await settleFake();
      expect(read).toHaveBeenCalledTimes(1);
      render(null, host);
      await vi.advanceTimersByTimeAsync(ASK_POLL_MS * 5);
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a screen removed while the post is in flight starts no poll", async () => {
    vi.useFakeTimers();
    try {
      const { api, read } = askApi({ yes: false });
      let reply: (out: StudyConversationOut) => void = () => undefined;
      api.postStudyAssistantTurn = vi.fn(
        () =>
          new Promise<StudyConversationOut>((resolve) => {
            reply = resolve;
          }),
      );
      const host = mountPreact(CardAssistant, {
        api,
        context: () => PAGE,
        onBack: NOOP,
      });
      typeFreeText(host, "What is a cache?");
      await settleFake();
      clickButton(host, "Send");
      await settleFake();
      render(null, host);
      reply(ASKED);
      await vi.advanceTimersByTimeAsync(ASK_POLL_MS * 5);
      expect(read).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a newer post stops the poll of the old ask", async () => {
    vi.useFakeTimers();
    try {
      const { api, read } = askApi({ yes: false });
      const root = mountPreactRoot(CardAssistant, {
        api,
        context: () => PAGE,
        onBack: NOOP,
      });
      typeFreeText(root, "What is a cache?");
      await settleFake();
      clickButton(root, "Send");
      await settleFake();
      expect(read).toHaveBeenCalledTimes(1);
      api.postStudyAssistantTurn = vi.fn(async () => CONVERSATION);
      clickButton(root, "Calibrate");
      await vi.advanceTimersByTimeAsync(ASK_POLL_MS * ASK_POLL_LIMIT);
      expect(read).toHaveBeenCalledTimes(1);
      expect(root.textContent).not.toContain("Kata has not answered yet.");
      expect(root.textContent).toContain("Because it is full.");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("CardAssistant", () => {
  it("starts a conversation with the page url and title before the first mode turn", async () => {
    const { api, start } = fakeApi();
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => PAGE,
      onBack: NOOP,
    });
    clickButton(root, "Calibrate");
    await flush();
    expect(start).toHaveBeenCalledWith({
      mode: "assistant",
      page_url: PAGE.pageUrl,
      page_title: PAGE.pageTitle,
    });
  });

  it("two posts before the start resolves share one started conversation", async () => {
    let resolveStart: (out: StudyConversationOut) => void = () => undefined;
    const startDone = new Promise<StudyConversationOut>((resolve) => {
      resolveStart = resolve;
    });
    const start = vi.fn(async () => startDone);
    const post = vi.fn(async () => CONVERSATION);
    const api: AssistantApi = {
      startStudyAssistant: start,
      postStudyAssistantTurn: post,
    };
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => PAGE,
      onBack: NOOP,
    });
    clickButton(root, "Calibrate");
    clickButton(root, "Report wrong");
    resolveStart(CONVERSATION);
    await flush();
    expect(start).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenNthCalledWith(
      1,
      7,
      expect.objectContaining({ button: "calibrate" }),
    );
    expect(post).toHaveBeenNthCalledWith(
      2,
      7,
      expect.objectContaining({ button: "report" }),
    );
  });

  it("explain it back opens its view and posts no turn", async () => {
    const { api, post } = fakeApi();
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => PAGE,
      onBack: NOOP,
    });
    clickButton(root, "Explain it back");
    await flush();
    expect(root.querySelector(".study-turn-answer")).not.toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    ["Quiz me", "quiz"],
    ["Calibrate", "calibrate"],
    ["Today's five minutes", "daily"],
    ["Report wrong", "report"],
  ])(
    "the %s button posts its turn with the page url and the selection",
    async (label, button) => {
      const { api, post } = fakeApi();
      const root = mountPreactRoot(CardAssistant, {
        api,
        context: () => PAGE,
        onBack: NOOP,
      });
      clickButton(root, label);
      await flush();
      expect(post).toHaveBeenCalledWith(7, {
        button,
        page_url: PAGE.pageUrl,
        selection: PAGE.selection,
      });
    },
  );

  it("Calibrate with no calibration wiring still posts the calibrate turn", async () => {
    const { api, post } = fakeApi();
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => PAGE,
      calibration: () => undefined,
      onBack: NOOP,
    });
    clickButton(root, "Calibrate");
    await flush();
    expect(post).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ button: "calibrate" }),
    );
  });

  it("posts the selection read at click time, not at mount time", async () => {
    const { api, post } = fakeApi();
    let selection = "first";
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => ({ ...PAGE, selection }),
      onBack: NOOP,
    });
    selection = "second";
    clickButton(root, "Report wrong");
    await flush();
    expect(post).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ button: "report", selection: "second" }),
    );
  });

  it("explain it back mounts the shared explain-back view", async () => {
    const { api } = fakeApi();
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => PAGE,
      onBack: NOOP,
    });
    expect(root.querySelector(".study-turn-answer")).toBeNull();
    clickButton(root, "Explain it back");
    await flush();
    expect(root.querySelector(".study-turn-answer")).not.toBeNull();
  });

  it("quiz me mounts the quiz of the kata turn and grades an answer without posting it", async () => {
    // The kata turn of a Quiz me post references the quiz the core created.
    const quizConversation: StudyConversationOut = {
      ...CONVERSATION,
      turns: [
        CONVERSATION.turns[0]!,
        { ...CONVERSATION.turns[1]!, ref_kind: "quiz", ref_id: 3 },
      ],
    };
    const answer = vi.fn(async () => ({
      ask_id: null,
      attempt_id: 1,
      quote: "the point quote",
      status: "graded" as const,
      verdict: "correct",
    }));
    const post = vi.fn(async () => quizConversation);
    const api: AssistantApi = {
      startStudyAssistant: vi.fn(async () => CONVERSATION),
      postStudyAssistantTurn: post,
      getStudyQuiz: vi.fn(async () => QUIZ),
      answerStudyQuizItem: answer,
      getStudyGrade: vi.fn(),
    };
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => PAGE,
      onBack: NOOP,
    });
    clickButton(root, "Quiz me");
    await vi.waitFor(() => {
      if (root.querySelector(".study-turn-answer") === null) throw new Error("quiz not mounted");
    });
    expect(root.querySelector(".study-turn-verdict")).toBeNull();
    const box = root.querySelector<HTMLInputElement>(".study-turn-answer");
    if (!box) throw new Error("no quiz answer box");
    box.value = "conduction";
    box.dispatchEvent(new Event("input"));
    await flush();
    root.querySelector<HTMLButtonElement>(".study-turn-submit")?.click();
    await vi.waitFor(() => {
      if (root.querySelector(".study-turn-verdict") === null) throw new Error("not graded yet");
    });
    expect(answer).toHaveBeenCalledWith(3, 0, { answer: "conduction" });
    expect(post).toHaveBeenCalledTimes(1);
    expect(root.querySelector(".study-turn-verdict")?.textContent).toBe(
      "correct",
    );
    expect(root.querySelector(".study-turn-quote")?.textContent).toContain(
      "the point quote",
    );
  });

  it("posts a typed free-text turn with the page url and the selection", async () => {
    const { api, post } = fakeApi();
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => PAGE,
      onBack: NOOP,
    });
    typeFreeText(root, "  why does it evict?  ");
    await flush();
    clickButton(root, "Send");
    await flush();
    expect(post).toHaveBeenCalledWith(7, {
      text: "why does it evict?",
      page_url: PAGE.pageUrl,
      selection: PAGE.selection,
    });
  });

  it("keeps the typed text in the box when the post fails", async () => {
    const api: AssistantApi = {
      startStudyAssistant: vi.fn(async () => CONVERSATION),
      postStudyAssistantTurn: vi.fn(async () => {
        throw new Error("offline");
      }),
    };
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => PAGE,
      onBack: NOOP,
    });
    typeFreeText(root, "why does it evict?");
    await flush();
    clickButton(root, "Send");
    await flush();
    const input = root.querySelector<HTMLInputElement>(
      ".assistant-free-text input",
    );
    expect(input?.value).toBe("why does it evict?");
    expect(root.querySelector(".assistant-error")).not.toBeNull();
  });

  it("shows user and kata turns from the conversation", async () => {
    const { api } = fakeApi();
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => PAGE,
      onBack: NOOP,
    });
    clickButton(root, "Quiz me");
    await flush();
    const turns = [...root.querySelectorAll(".assistant-turn")];
    expect(turns.map((t) => t.className)).toEqual([
      "assistant-turn user",
      "assistant-turn kata",
    ]);
    expect(turns[1]?.textContent).toContain("Because it is full.");
  });

  it("shows the shared error text when a call fails", async () => {
    const failure = new Error("offline");
    const api: AssistantApi = {
      startStudyAssistant: vi.fn(async () => {
        throw failure;
      }),
      postStudyAssistantTurn: vi.fn(async () => CONVERSATION),
    };
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => PAGE,
      onBack: NOOP,
    });
    clickButton(root, "Calibrate");
    await flush();
    const status = root.querySelector(".assistant-error");
    expect(status?.textContent).toBe(studyMessage(failure));
  });

  it("retries the start after a failed first start", async () => {
    const start = vi
      .fn<AssistantApi["startStudyAssistant"]>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(CONVERSATION);
    const post = vi.fn(async () => CONVERSATION);
    const api: AssistantApi = {
      startStudyAssistant: start,
      postStudyAssistantTurn: post,
    };
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => PAGE,
      onBack: NOOP,
    });
    clickButton(root, "Calibrate");
    await flush();
    expect(root.querySelector(".assistant-error")).not.toBeNull();
    clickButton(root, "Report wrong");
    await flush();
    expect(start).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ button: "report" }),
    );
  });

  it("keeps the turn list of the latest post when replies arrive out of order", async () => {
    const replies: Array<(out: StudyConversationOut) => void> = [];
    const turnsWith = (text: string): StudyConversationOut => ({
      ...CONVERSATION,
      turns: [{ ...CONVERSATION.turns[1]!, text }],
    });
    const api: AssistantApi = {
      startStudyAssistant: vi.fn(async () => CONVERSATION),
      postStudyAssistantTurn: vi.fn(
        () =>
          new Promise<StudyConversationOut>((resolve) => replies.push(resolve)),
      ),
    };
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => PAGE,
      onBack: NOOP,
    });
    // Both posts go out before either settles: the buttons only disable after the second click renders.
    clickButton(root, "Quiz me");
    clickButton(root, "Report wrong");
    await flush();
    expect(replies).toHaveLength(2);
    replies[1]!(turnsWith("later reply"));
    await flush();
    replies[0]!(turnsWith("earlier reply"));
    await flush();
    expect(root.querySelector(".assistant-turns")?.textContent).toContain(
      "later reply",
    );
    expect(root.querySelector(".assistant-turns")?.textContent).not.toContain(
      "earlier reply",
    );
  });

  it("keeps the buttons disabled until the last of two posts settles", async () => {
    const replies: Array<(out: StudyConversationOut) => void> = [];
    const api: AssistantApi = {
      startStudyAssistant: vi.fn(async () => CONVERSATION),
      postStudyAssistantTurn: vi.fn(
        () =>
          new Promise<StudyConversationOut>((resolve) => replies.push(resolve)),
      ),
    };
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => PAGE,
      onBack: NOOP,
    });
    clickButton(root, "Quiz me");
    clickButton(root, "Report wrong");
    await flush();
    const calibrate = [...root.querySelectorAll("button")].find(
      (b) => b.textContent === "Calibrate",
    );
    expect(calibrate?.disabled).toBe(true);
    replies[0]!(CONVERSATION);
    await flush();
    expect(calibrate?.disabled).toBe(true);
    replies[1]!(CONVERSATION);
    await flush();
    expect(calibrate?.disabled).toBe(false);
  });

  it("explain it back with no calibration wiring opens its view and posts nothing on submit", async () => {
    const { api, post } = fakeApi();
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => PAGE,
      onBack: NOOP,
    });
    clickButton(root, "Explain it back");
    await flush();
    const answer = root.querySelector<HTMLTextAreaElement>(".study-turn-answer");
    if (!answer) throw new Error("no explain-back answer box");
    answer.value = "heat moves by contact";
    answer.dispatchEvent(new Event("input"));
    await flush();
    root.querySelector<HTMLButtonElement>(".study-turn-submit")?.click();
    await flush();
    expect(post).not.toHaveBeenCalled();
  });

  it("keeps the quiz progress when the person types in the free-text box mid-quiz", async () => {
    const quizConversation: StudyConversationOut = {
      ...CONVERSATION,
      turns: [
        CONVERSATION.turns[0]!,
        { ...CONVERSATION.turns[1]!, ref_kind: "quiz", ref_id: 3 },
      ],
    };
    const getQuiz = vi.fn(async () => QUIZ);
    const api: AssistantApi = {
      startStudyAssistant: vi.fn(async () => CONVERSATION),
      postStudyAssistantTurn: vi.fn(async () => quizConversation),
      getStudyQuiz: getQuiz,
      answerStudyQuizItem: vi.fn(async () => ({
        ask_id: null,
        attempt_id: 1,
        quote: "the point quote",
        status: "graded" as const,
        verdict: "correct",
      })),
      getStudyGrade: vi.fn(),
    };
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => PAGE,
      onBack: NOOP,
    });
    clickButton(root, "Quiz me");
    await vi.waitFor(() => {
      if (root.querySelector(".study-turn-answer") === null) throw new Error("quiz not mounted");
    });
    const box = root.querySelector<HTMLInputElement>(".study-turn-answer");
    if (!box) throw new Error("no quiz answer box");
    box.value = "conduction";
    box.dispatchEvent(new Event("input"));
    await flush();
    root.querySelector<HTMLButtonElement>(".study-turn-submit")?.click();
    await vi.waitFor(() => {
      if (root.querySelector(".study-turn-next") === null) throw new Error("not graded yet");
    });
    root.querySelector<HTMLButtonElement>(".study-turn-next")?.click();
    await vi.waitFor(() => {
      if (root.querySelector(".quiz-finished") === null) throw new Error("no result list yet");
    });
    typeFreeText(root, "still here");
    // Preact runs effects after a frame, so one timer tick is not enough to see a reset.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(root.querySelector(".quiz-finished")).not.toBeNull();
    expect(getQuiz).toHaveBeenCalledTimes(1);
  });

  it("a free-text turn sent mid-quiz keeps the quiz mounted with its results", async () => {
    const quizConversation: StudyConversationOut = {
      ...CONVERSATION,
      turns: [
        CONVERSATION.turns[0]!,
        { ...CONVERSATION.turns[1]!, ref_kind: "quiz", ref_id: 3 },
      ],
    };
    const getQuiz = vi.fn(async () => QUIZ);
    const post = vi
      .fn()
      .mockResolvedValueOnce(quizConversation)
      .mockResolvedValueOnce(CONVERSATION);
    const api: AssistantApi = {
      startStudyAssistant: vi.fn(async () => CONVERSATION),
      postStudyAssistantTurn: post,
      getStudyQuiz: getQuiz,
      answerStudyQuizItem: vi.fn(async () => ({
        ask_id: null,
        attempt_id: 1,
        quote: "the point quote",
        status: "graded" as const,
        verdict: "correct",
      })),
      getStudyGrade: vi.fn(),
    };
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => PAGE,
      onBack: NOOP,
    });
    clickButton(root, "Quiz me");
    await vi.waitFor(() => {
      if (root.querySelector(".study-turn-answer") === null) throw new Error("quiz not mounted");
    });
    const box = root.querySelector<HTMLInputElement>(".study-turn-answer");
    if (!box) throw new Error("no quiz answer box");
    box.value = "conduction";
    box.dispatchEvent(new Event("input"));
    await flush();
    root.querySelector<HTMLButtonElement>(".study-turn-submit")?.click();
    await vi.waitFor(() => {
      if (root.querySelector(".study-turn-next") === null) throw new Error("not graded yet");
    });
    root.querySelector<HTMLButtonElement>(".study-turn-next")?.click();
    await vi.waitFor(() => {
      if (root.querySelector(".quiz-finished") === null) throw new Error("no result list yet");
    });
    typeFreeText(root, "still here");
    await flush();
    clickButton(root, "Send");
    await vi.waitFor(() => {
      if (post.mock.calls.length < 2) throw new Error("free-text turn not sent");
    });
    await flush();
    expect(root.querySelector(".quiz-finished")).not.toBeNull();
    expect(getQuiz).toHaveBeenCalledTimes(1);
  });

  it("explain it back queues the check for the concept and shows the covered and missed points", async () => {
    const { api, post } = fakeApi();
    const queue = vi.fn(async () => ({
      job_id: 4,
      status: "pending" as const,
    }));
    const read = vi.fn(async () => ({
      covered: [1],
      follow_up: { point_id: 2, question: "Why does heat rise?" },
      job_id: 4,
      missed: [2],
      status: "answered" as const,
      wrong: [],
    }));
    const calibrationApi = {
      startStudyCalibration: vi.fn(),
      answerStudyCalibration: vi.fn(),
    };
    const root = mountPreactRoot(CardAssistant, {
      api: {
        ...api,
        postStudyExplainBack: queue,
        getStudyExplainBack: read,
        getGraphConcept: vi.fn(async () => CONCEPT),
      },
      context: () => PAGE,
      calibration: () => ({
        kind: "matched",
        api: calibrationApi,
        conceptId: studyId(9),
      }),
      onBack: NOOP,
    });
    clickButton(root, "Explain it back");
    await flush();
    const answer =
      root.querySelector<HTMLTextAreaElement>(".study-turn-answer");
    if (!answer) throw new Error("no explain-back answer box");
    answer.value = "heat moves by conduction";
    answer.dispatchEvent(new Event("input"));
    await flush();
    root.querySelector<HTMLButtonElement>(".study-turn-submit")?.click();
    await vi.waitFor(() => {
      if (root.querySelector(".study-turn-covered") === null) throw new Error("check not shown yet");
    });
    expect(queue).toHaveBeenCalledWith({
      concept_id: 9,
      explanation: "heat moves by conduction",
    });
    expect(read).toHaveBeenCalledWith(4);
    // The explanation goes to the explain job only: no turn is posted.
    expect(post).not.toHaveBeenCalled();
    expect(root.querySelector(".study-turn-covered")?.textContent).toContain(
      CONDUCTION_QUESTION,
    );
    expect(root.querySelector(".study-turn-missed")?.textContent).toContain(
      CONVECTION_QUESTION,
    );
    expect(root.querySelector(".study-turn-follow-up")?.textContent).toContain(
      "Why does heat rise?",
    );
  });

  it("explain it back clears the last grade before a failed second check", async () => {
    const { api } = fakeApi();
    const queue = vi
      .fn()
      .mockResolvedValueOnce({ job_id: 4, status: "pending" as const })
      .mockRejectedValueOnce(new Error("core down"));
    const read = vi.fn(async () => ({
      covered: [1],
      follow_up: null,
      job_id: 4,
      missed: [2],
      status: "answered" as const,
      wrong: [],
    }));
    const root = mountPreactRoot(CardAssistant, {
      api: {
        ...api,
        postStudyExplainBack: queue,
        getStudyExplainBack: read,
        getGraphConcept: vi.fn(async () => CONCEPT),
      },
      context: () => PAGE,
      calibration: () => ({
        kind: "matched",
        api: {
          startStudyCalibration: vi.fn(),
          answerStudyCalibration: vi.fn(),
        },
        conceptId: studyId(9),
      }),
      onBack: NOOP,
    });
    clickButton(root, "Explain it back");
    await flush();
    await submitExplanation(root, "heat moves by conduction");
    expect(root.querySelector(".study-turn-covered")?.textContent).toContain(
      CONDUCTION_QUESTION,
    );
    await submitExplanation(root, "heat");
    expect(root.querySelector(".study-turn-status.err")).not.toBeNull();
    expect(root.querySelector(".study-turn-covered")).toBeNull();
    expect(root.querySelector(".study-turn-missed")).toBeNull();
  });

  it("explain it back waits on a pending check and then shows the answered points", async () => {
    vi.useFakeTimers();
    try {
      const { api } = fakeApi();
      const read = vi
        .fn()
        .mockResolvedValueOnce({
          covered: [],
          job_id: 6,
          missed: [],
          status: "pending",
          wrong: [],
        })
        .mockResolvedValueOnce({
          covered: [1],
          follow_up: null,
          job_id: 6,
          missed: [2],
          status: "answered",
          wrong: [],
        });
      const root = mountPreactRoot(CardAssistant, {
        api: {
          ...api,
          postStudyExplainBack: vi.fn(async () => ({
            job_id: 6,
            status: "pending" as const,
          })),
          getStudyExplainBack: read,
          getGraphConcept: vi.fn(async () => CONCEPT),
        },
        context: () => PAGE,
        calibration: () => ({
          kind: "matched",
          api: {
            startStudyCalibration: vi.fn(),
            answerStudyCalibration: vi.fn(),
          },
          conceptId: studyId(9),
        }),
        onBack: NOOP,
      });
      clickButton(root, "Explain it back");
      await vi.advanceTimersByTimeAsync(0);
      await submitExplanation(root, "heat moves by conduction", settleFake);
      expect(read).toHaveBeenCalledTimes(1);
      expect(root.querySelector(".study-turn-covered")).toBeNull();
      await vi.advanceTimersByTimeAsync(POLL_MS);
      expect(read).toHaveBeenCalledTimes(2);
      expect(root.querySelector(".study-turn-covered")?.textContent).toContain(
        CONDUCTION_QUESTION,
      );
      expect(root.querySelector(".study-turn-missed")?.textContent).toContain(
        CONVECTION_QUESTION,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("explain it back gives up after the poll limit and shows the pending error", async () => {
    vi.useFakeTimers();
    try {
      const { api } = fakeApi();
      const read = vi.fn(async () => ({
        covered: [],
        job_id: 7,
        missed: [],
        status: "pending" as const,
        wrong: [],
      }));
      const root = mountPreactRoot(CardAssistant, {
        api: {
          ...api,
          postStudyExplainBack: vi.fn(async () => ({
            job_id: 7,
            status: "pending" as const,
          })),
          getStudyExplainBack: read,
          getGraphConcept: vi.fn(async () => CONCEPT),
        },
        context: () => PAGE,
        calibration: () => ({
          kind: "matched",
          api: {
            startStudyCalibration: vi.fn(),
            answerStudyCalibration: vi.fn(),
          },
          conceptId: studyId(9),
        }),
        onBack: NOOP,
      });
      clickButton(root, "Explain it back");
      await vi.advanceTimersByTimeAsync(0);
      await submitExplanation(root, "heat moves by conduction", settleFake);
      // Reads at 0 s, 1 s, ... 59 s; the wait after the last read ends at 60 s and the check gives up.
      await vi.advanceTimersByTimeAsync(POLL_MS * POLL_LIMIT);
      expect(read).toHaveBeenCalledTimes(POLL_LIMIT);
      expect(root.querySelector(".study-turn-status.err")).not.toBeNull();
      expect(root.querySelector(".study-turn-covered")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("explain it back shows the failed check as the turn's error line", async () => {
    const { api } = fakeApi();
    const root = mountPreactRoot(CardAssistant, {
      api: {
        ...api,
        postStudyExplainBack: vi.fn(async () => ({
          job_id: 5,
          status: "pending" as const,
        })),
        getStudyExplainBack: vi.fn(async () => ({
          covered: [],
          job_id: 5,
          missed: [],
          status: "failed" as const,
          wrong: [],
        })),
        getGraphConcept: vi.fn(async () => CONCEPT),
      },
      context: () => PAGE,
      calibration: () => ({
        kind: "matched",
        api: {
          startStudyCalibration: vi.fn(),
          answerStudyCalibration: vi.fn(),
        },
        conceptId: studyId(9),
      }),
      onBack: NOOP,
    });
    clickButton(root, "Explain it back");
    await flush();
    const answer =
      root.querySelector<HTMLTextAreaElement>(".study-turn-answer");
    if (!answer) throw new Error("no explain-back answer box");
    answer.value = "heat";
    answer.dispatchEvent(new Event("input"));
    await flush();
    root.querySelector<HTMLButtonElement>(".study-turn-submit")?.click();
    await flush();
    expect(root.querySelector(".study-turn-status.err")).not.toBeNull();
    expect(root.querySelector(".study-turn-covered")).toBeNull();
  });

  it("report wrong sends the matched study concept id", async () => {
    const { api, post } = fakeApi();
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => PAGE,
      calibration: () => ({
        kind: "matched",
        api: { startStudyCalibration: vi.fn(), answerStudyCalibration: vi.fn() },
        conceptId: studyId(9),
      }),
      onBack: NOOP,
    });
    clickButton(root, "Report wrong");
    await flush();
    expect(post).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ button: "report", concept_id: 9 }),
    );
  });

  it("report wrong is off with the reason when no concept matches", () => {
    const { api, post } = fakeApi();
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => PAGE,
      calibration: () => ({ kind: "unmatched", reason: "none" }),
      onBack: NOOP,
    });
    const report = [...root.querySelectorAll("button")].find((b) => b.textContent === "Report wrong");
    expect(report?.disabled).toBe(true);
    expect(root.querySelector(".assistant-reason")?.textContent).toContain(
      "No study concept matches this page.",
    );
    expect(post).not.toHaveBeenCalled();
  });

  it("turns with empty text are not listed", async () => {
    const withEmpty: StudyConversationOut = {
      ...CONVERSATION,
      turns: [{ ...CONVERSATION.turns[1]!, id: 5, text: "" }, CONVERSATION.turns[1]!],
    };
    const api: AssistantApi = {
      startStudyAssistant: vi.fn(async () => CONVERSATION),
      postStudyAssistantTurn: vi.fn(async () => withEmpty),
    };
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => PAGE,
      onBack: NOOP,
    });
    clickButton(root, "Report wrong");
    await flush();
    expect(root.querySelectorAll(".assistant-turn")).toHaveLength(1);
  });

  it("a second Quiz me press starts the new quiz at its first question", async () => {
    const quizTurn = (quizId: number): StudyConversationOut => ({
      ...CONVERSATION,
      turns: [
        CONVERSATION.turns[0]!,
        { ...CONVERSATION.turns[1]!, ref_kind: "quiz", ref_id: quizId },
      ],
    });
    const second: StudyQuizOut = {
      id: 4,
      items: [{ ...QUIZ.items[0]!, question_text: "What is radiation?" }],
    };
    const api: AssistantApi = {
      startStudyAssistant: vi.fn(async () => CONVERSATION),
      postStudyAssistantTurn: vi
        .fn()
        .mockResolvedValueOnce(quizTurn(3))
        .mockResolvedValueOnce(quizTurn(4)),
      getStudyQuiz: vi.fn(async (quizId: number) => (quizId === 3 ? QUIZ : second)),
      answerStudyQuizItem: vi.fn(),
      getStudyGrade: vi.fn(),
    };
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => PAGE,
      onBack: NOOP,
    });
    clickButton(root, "Quiz me");
    await vi.waitFor(() => {
      if (root.querySelector(".question")?.textContent !== "What is conduction?")
        throw new Error("first quiz not shown");
    });
    clickButton(root, "Quiz me");
    await vi.waitFor(() => {
      if (root.querySelector(".question")?.textContent !== "What is radiation?")
        throw new Error("second quiz not shown");
    });
    expect(root.querySelector(".quiz-progress")?.textContent).toBe("Question 1 of 1");
  });

  it("back calls onBack", () => {
    const { api } = fakeApi();
    const onBack = vi.fn();
    const root = mountPreact(CardAssistant, {
      api,
      context: () => PAGE,
      onBack,
    });
    clickButton(root, "Back");
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});

/** Paragraph of the selection: read at send time, sent with typed text only. */
describe("CardAssistant selection paragraph", () => {
  it("posts the paragraph with a typed free-text turn", async () => {
    const { api, post } = fakeApi();
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => ({ ...PAGE, paragraph: "Cache paragraph." }),
      onBack: NOOP,
    });
    typeFreeText(root, "why?");
    await flush();
    clickButton(root, "Send");
    await flush();
    expect(post).toHaveBeenCalledWith(
      CONVERSATION.id,
      expect.objectContaining({ text: "why?", paragraph: "Cache paragraph." }),
    );
  });

  it("posts no paragraph with a button turn", async () => {
    const { api, post } = fakeApi();
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => ({ ...PAGE, paragraph: "Cache paragraph." }),
      onBack: NOOP,
    });
    clickButton(root, "Report wrong");
    await flush();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]?.[1]).not.toHaveProperty("paragraph");
  });

  it("reads the page only at send time, and sends the paragraph of that time", async () => {
    const { api, post } = fakeApi();
    let paragraph = "first paragraph.";
    const context = vi.fn(() => ({ ...PAGE, paragraph }));
    const root = mountPreactRoot(CardAssistant, { api, context, onBack: NOOP });
    expect(context).not.toHaveBeenCalled();
    paragraph = "second paragraph.";
    typeFreeText(root, "why?");
    await flush();
    clickButton(root, "Send");
    await flush();
    expect(context).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]?.[1]).toHaveProperty("paragraph", "second paragraph.");
  });
});

describe("card host page selection", () => {
  it("sends the selection and its paragraph that the person had before moving into the card", async () => {
    document.body.innerHTML = '<p id="para">Cache <span id="word">paragraph</span> with words.</p>';
    const { api, post } = fakeApi();
    const runtime: CardRuntime = {
      sendMessage: vi.fn(() => Promise.resolve({ ok: true, data: null })),
    };
    const cards = mountCardHost(document, runtime, { assistant: api });
    try {
      const word = document.getElementById("word")?.firstChild;
      if (word === undefined || word === null) throw new Error("no word");
      const range = document.createRange();
      range.setStart(word, 0);
      range.setEnd(word, "paragraph".length);
      document.getSelection()?.removeAllRanges();
      document.getSelection()?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
      cards.open();
      clickButton(cards.shadow, "Ask kata");
      const field = cards.shadow.querySelector<HTMLInputElement>(".assistant-free-text input");
      if (!field) throw new Error("no free text box");
      // Focusing the card collapses the page selection, as a real browser does.
      field.focus();
      document.getSelection()?.removeAllRanges();
      document.dispatchEvent(new Event("selectionchange"));
      field.value = "why?";
      field.dispatchEvent(new Event("input"));
      await flush();
      expect(post).not.toHaveBeenCalled();
      clickButton(cards.shadow, "Send");
      await flush();
      expect(post).toHaveBeenCalledWith(
        CONVERSATION.id,
        expect.objectContaining({
          text: "why?",
          selection: "paragraph",
          paragraph: "Cache paragraph with words.",
        }),
      );
    } finally {
      cards.dispose();
      document.getSelection()?.removeAllRanges();
      document.body.innerHTML = "";
    }
  });

  it("sends neither the selection nor its paragraph once the page itself dropped the selection", async () => {
    document.body.innerHTML = '<p id="para">Cache paragraph with words.</p>';
    const { api, post } = fakeApi();
    const runtime: CardRuntime = {
      sendMessage: vi.fn(() => Promise.resolve({ ok: true, data: null })),
    };
    const cards = mountCardHost(document, runtime, { assistant: api });
    try {
      const para = document.getElementById("para")?.firstChild;
      if (para === undefined || para === null) throw new Error("no paragraph");
      const range = document.createRange();
      range.setStart(para, 0);
      range.setEnd(para, 5);
      document.getSelection()?.removeAllRanges();
      document.getSelection()?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
      // An action on the page drops the selection; the focus stays on the page.
      document.getSelection()?.removeAllRanges();
      document.dispatchEvent(new Event("selectionchange"));
      cards.open();
      clickButton(cards.shadow, "Ask kata");
      const field = cards.shadow.querySelector<HTMLInputElement>(".assistant-free-text input");
      if (!field) throw new Error("no free text box");
      field.value = "why?";
      field.dispatchEvent(new Event("input"));
      await flush();
      clickButton(cards.shadow, "Send");
      await flush();
      expect(post).toHaveBeenCalledWith(
        CONVERSATION.id,
        expect.objectContaining({ text: "why?", selection: "", paragraph: "" }),
      );
    } finally {
      cards.dispose();
      document.getSelection()?.removeAllRanges();
      document.body.innerHTML = "";
    }
  });
});

describe("CardAssistant superseded check", () => {
  /** Answers a check, sends a newer question, and runs both polls to their limit with the ask at `status`. */
  async function supersededCheck(status: string): Promise<HTMLElement> {
    // The reply to the newer question: its user turn (ask 7) is the screen's newest ask; the check's ask is still graded.
    const newerAsk: StudyConversationOut = {
      ...GRADING,
      turns: [
        ...GRADING.turns,
        { ask_id: 7, id: 13, ref_id: null, ref_kind: null, role: "user", selection: "", text: "Another question?" },
      ],
    };
    const post = vi
      .fn()
      .mockResolvedValueOnce(WITH_CHECK)
      .mockResolvedValueOnce(GRADING)
      .mockResolvedValueOnce(newerAsk);
    const read = vi.fn(async () => GRADING);
    const root = checkScreen({ read, post, status });
    await showCheck(root, settleFake);
    await answerCheck(root, "Because it is full.", settleFake);
    typeFreeText(root, "Another question?");
    await settleFake();
    clickButton(root, "Send");
    await settleFake();
    await vi.advanceTimersByTimeAsync(ASK_POLL_MS * ASK_POLL_LIMIT);
    return root;
  }

  it("brings the check field back with the typed answer when its grade ask failed", async () => {
    vi.useFakeTimers();
    try {
      const root = await supersededCheck("failed");
      expect(checkField(root)?.value).toBe("Because it is full.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the verdict of a check whose reply was superseded by a newer reply shown before the verdict", async () => {
    vi.useFakeTimers();
    try {
      const newerAsk: StudyConversationOut = {
        ...GRADING,
        turns: [
          ...GRADING.turns,
          { ask_id: 7, id: 13, ref_id: null, ref_kind: null, role: "user", selection: "", text: "Another question?" },
        ],
      };
      const newerAnswered: StudyConversationOut = {
        ...newerAsk,
        turns: [
          ...newerAsk.turns,
          { ask_id: 7, id: 14, ref_id: null, ref_kind: null, role: "kata", selection: "", text: "Another answer." },
        ],
      };
      // The newer question is answered before the grade verdict exists; the verdict appears after that read.
      let current: StudyConversationOut = GRADING;
      const read = vi.fn(async () => current);
      const post = vi
        .fn()
        .mockResolvedValueOnce(WITH_CHECK)
        .mockResolvedValueOnce(GRADING)
        .mockResolvedValueOnce(newerAsk);
      const root = checkScreen({ read, post });
      await showCheck(root, settleFake);
      await answerCheck(root, "Because it is full.", settleFake);
      typeFreeText(root, "Another question?");
      await settleFake();
      clickButton(root, "Send");
      await settleFake();
      current = newerAnswered;
      await vi.advanceTimersByTimeAsync(ASK_POLL_MS);
      current = GRADED;
      await vi.advanceTimersByTimeAsync(ASK_POLL_MS);
      expect(root.textContent).toContain("Another answer.");
      expect(root.textContent).toContain("Correct.");
      // The verdict (turn 12) is older than the newer answer (turn 14): it stays in front of it.
      const screenText = root.textContent ?? "";
      expect(screenText.indexOf("Correct.")).toBeLessThan(screenText.indexOf("Another answer."));
      expect(checkField(root)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("brings the check field back with the typed answer when its ask was still pending at the limit", async () => {
    vi.useFakeTimers();
    try {
      const root = await supersededCheck("pending");
      expect(checkField(root)?.value).toBe("Because it is full.");
    } finally {
      vi.useRealTimers();
    }
  });
});

/** Tutor check: the conversation of a check question (turn 10), its grade ask (job 6) and the verdict. */
const CHECK_ID = 10;
const GRADE_ASK_ID = 6;
const CHECK_TURN: StudyConversationOut["turns"][number] = {
  ask_id: null,
  id: CHECK_ID,
  ref_id: null,
  ref_kind: "tutor_check",
  role: "kata",
  selection: "",
  text: "Why does the cache evict?",
};
const WITH_CHECK: StudyConversationOut = {
  ...CONVERSATION,
  turns: [...CONVERSATION.turns, CHECK_TURN],
};
const GRADING: StudyConversationOut = {
  ...WITH_CHECK,
  turns: [
    ...WITH_CHECK.turns,
    {
      ask_id: GRADE_ASK_ID,
      id: 11,
      ref_id: null,
      ref_kind: null,
      role: "user",
      selection: "",
      text: "Because it is full.",
    },
  ],
};
const GRADED: StudyConversationOut = {
  ...GRADING,
  turns: [
    ...GRADING.turns,
    {
      ask_id: GRADE_ASK_ID,
      id: 12,
      ref_id: null,
      ref_kind: null,
      role: "kata",
      selection: "",
      text: "Correct.",
    },
  ],
};

/** The assistant screen with a check question shown: the free-text turn returns it, the answer post returns `post`'s reply. */
function checkScreen(options: {
  read: ReturnType<typeof vi.fn<NonNullable<AssistantApi["getStudyAssistant"]>>>;
  post: ReturnType<typeof vi.fn<AssistantApi["postStudyAssistantTurn"]>>;
  status?: string;
}): HTMLElement {
  const api: AssistantApi = {
    startStudyAssistant: vi.fn(async () => CONVERSATION),
    postStudyAssistantTurn: options.post,
    getStudyAssistant: options.read,
    getStudyAsk: vi.fn(async () => ({
      job_id: GRADE_ASK_ID,
      output: null,
      status: options.status ?? "pending",
    })),
  };
  return mountPreactRoot(CardAssistant, { api, context: () => PAGE, onBack: NOOP });
}

/** Sends one free-text turn, so the reply shows the check question. */
async function showCheck(root: HTMLElement, settle: () => Promise<void> = flush): Promise<void> {
  typeFreeText(root, "quiz me");
  await settle();
  clickButton(root, "Send");
  await settle();
}

function checkField(root: ParentNode): HTMLInputElement | null {
  return root.querySelector<HTMLInputElement>(".tutor-check input");
}

/** Types the answer into the check field and clicks its button. */
async function answerCheck(
  root: HTMLElement,
  text: string,
  settle: () => Promise<void> = flush,
): Promise<void> {
  const input = checkField(root);
  if (!input) throw new Error("no check answer box");
  input.value = text;
  input.dispatchEvent(new Event("input"));
  await settle();
  clickButton(root, "Answer");
  await settle();
}

describe("CardAssistant tutor check", () => {
  it("shows the check question with an answer field and button", async () => {
    const post = vi.fn().mockResolvedValueOnce(WITH_CHECK);
    const root = checkScreen({ read: vi.fn(async () => WITH_CHECK), post });
    await showCheck(root);
    expect(root.querySelector(".tutor-check")?.textContent).toContain("Why does the cache evict?");
    expect(checkField(root)).not.toBeNull();
    expect(root.querySelector(".tutor-check-send")?.textContent).toBe("Answer");
  });

  it("posts the answer with its check turn id, and reads the conversation until the verdict shows", async () => {
    vi.useFakeTimers();
    try {
      const post = vi.fn().mockResolvedValueOnce(WITH_CHECK).mockResolvedValueOnce(GRADING);
      const read = vi.fn().mockResolvedValueOnce(GRADING).mockResolvedValue(GRADED);
      const root = checkScreen({ read, post });
      await showCheck(root, settleFake);
      await answerCheck(root, "Because it is full.", settleFake);
      expect(post).toHaveBeenLastCalledWith(
        CONVERSATION.id,
        expect.objectContaining({ text: "Because it is full.", check_turn_id: CHECK_ID }),
      );
      expect(root.textContent).not.toContain("Correct.");
      await vi.advanceTimersByTimeAsync(ASK_POLL_MS);
      expect(read).toHaveBeenCalledTimes(2);
      expect(root.textContent).toContain("Correct.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides the answer field while the answer is graded and once it is graded", async () => {
    vi.useFakeTimers();
    try {
      const post = vi.fn().mockResolvedValueOnce(WITH_CHECK).mockResolvedValueOnce(GRADING);
      const read = vi.fn().mockResolvedValueOnce(GRADING).mockResolvedValue(GRADED);
      const root = checkScreen({ read, post });
      await showCheck(root, settleFake);
      await answerCheck(root, "Because it is full.", settleFake);
      expect(checkField(root)).toBeNull();
      await vi.advanceTimersByTimeAsync(ASK_POLL_MS);
      expect(root.textContent).toContain("Correct.");
      expect(checkField(root)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the typed answer in the field when the post is refused", async () => {
    const post = vi.fn().mockResolvedValueOnce(WITH_CHECK).mockRejectedValueOnce(new Error("refused"));
    const root = checkScreen({ read: vi.fn(async () => WITH_CHECK), post });
    await showCheck(root);
    await answerCheck(root, "Because it is full.");
    expect(checkField(root)?.value).toBe("Because it is full.");
  });

  it("returns the field with the typed answer, and no Retry, when the grade ask failed", async () => {
    vi.useFakeTimers();
    try {
      const post = vi.fn().mockResolvedValueOnce(WITH_CHECK).mockResolvedValueOnce(GRADING);
      const read = vi.fn(async () => GRADING);
      const root = checkScreen({ read, post, status: "failed" });
      await showCheck(root, settleFake);
      await answerCheck(root, "Because it is full.", settleFake);
      await vi.advanceTimersByTimeAsync(ASK_POLL_MS * ASK_POLL_LIMIT);
      expect(root.textContent).toContain("Kata could not grade the answer. Answer again.");
      expect(checkField(root)?.value).toBe("Because it is full.");
      expect(root.querySelector(".retry")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns the field with the typed answer, and no Retry, when the answered ask gave no verdict", async () => {
    vi.useFakeTimers();
    try {
      const post = vi.fn().mockResolvedValueOnce(WITH_CHECK).mockResolvedValueOnce(GRADING);
      const read = vi.fn(async () => GRADING);
      const root = checkScreen({ read, post, status: "answered" });
      await showCheck(root, settleFake);
      await answerCheck(root, "Because it is full.", settleFake);
      await vi.advanceTimersByTimeAsync(ASK_POLL_MS * ASK_POLL_LIMIT);
      expect(root.textContent).toContain("Kata gave no verdict on the answer. Answer again.");
      expect(checkField(root)?.value).toBe("Because it is full.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the pending message with Retry and the field back when the ask is still pending at the limit", async () => {
    vi.useFakeTimers();
    try {
      const post = vi.fn().mockResolvedValueOnce(WITH_CHECK).mockResolvedValueOnce(GRADING);
      const answered = { yes: false };
      const read = vi.fn(async () => (answered.yes ? GRADED : GRADING));
      const root = checkScreen({ read, post, status: "pending" });
      await showCheck(root, settleFake);
      await answerCheck(root, "Because it is full.", settleFake);
      await vi.advanceTimersByTimeAsync(ASK_POLL_MS * ASK_POLL_LIMIT);
      expect(root.textContent).toContain("Kata has not answered yet.");
      expect(checkField(root)?.value).toBe("Because it is full.");
      answered.yes = true;
      clickButton(root, "Retry");
      await settleFake();
      expect(root.textContent).toContain("Correct.");
      expect(checkField(root)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
