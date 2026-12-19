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
import { userMessage } from "../src/ui/userMessage";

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

/** Flushes pending Preact renders and resolved promises. */
const flush = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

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

  it.each([
    ["Explain it back", "explain_back"],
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
    expect(post).toHaveBeenCalledWith(7, expect.objectContaining({ button: "calibrate" }));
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
    expect(status?.textContent).toBe(userMessage(failure));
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
    clickButton(root, "Explain it back");
    await flush();
    const answer =
      root.querySelector<HTMLTextAreaElement>(".study-turn-answer");
    if (!answer) throw new Error("no explain-back answer box");
    answer.value = "second";
    answer.dispatchEvent(new Event("input"));
    await flush();
    root.querySelector<HTMLButtonElement>(".study-turn-submit")?.click();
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
    clickButton(root, "Explain it back");
    await flush();
    const answer =
      root.querySelector<HTMLTextAreaElement>(".study-turn-answer");
    if (!answer) throw new Error("no explain-back answer box");
    answer.value = "second";
    answer.dispatchEvent(new Event("input"));
    await flush();
    root.querySelector<HTMLButtonElement>(".study-turn-submit")?.click();
    await flush();
    replies[0]!(CONVERSATION);
    await flush();
    const calibrate = [...root.querySelectorAll("button")].find(
      (b) => b.textContent === "Calibrate",
    );
    expect(calibrate?.disabled).toBe(true);
    replies[1]!(CONVERSATION);
    await flush();
    expect(calibrate?.disabled).toBe(false);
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
