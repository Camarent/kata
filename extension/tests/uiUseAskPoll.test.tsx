import { render } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ROLE_KATA,
  useAskPoll,
  type AskPollScreen,
} from "../src/ui/card/useAskPoll";
import type { StudyConversationOut } from "../src/coreClientStudyFront";

type AskPollHook = ReturnType<typeof useAskPoll>;

const CONVERSATION_ID = 7;
const ASK_ID = 41;
const CHECK_TURN_ID = 5;

/** A conversation whose kata turn of the ask is the verdict of the check turn. */
const VERDICT_CONVERSATION: StudyConversationOut = {
  id: CONVERSATION_ID,
  mode: "assistant",
  page_title: "Cache notes",
  page_url: "https://example.test/cache",
  turns: [
    {
      ask_id: null,
      id: CHECK_TURN_ID,
      ref_id: null,
      ref_kind: null,
      role: "user",
      selection: "",
      text: "entries leave when full",
    },
    {
      ask_id: ASK_ID,
      id: 6,
      ref_id: null,
      ref_kind: null,
      role: ROLE_KATA,
      selection: "",
      text: "Right, the oldest entry leaves first.",
    },
  ],
};

/** Lets preact flush the state updates the hook made. */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("useAskPoll", () => {
  let container: HTMLElement | null = null;

  afterEach(() => {
    if (container !== null) {
      render(null, container);
      container.remove();
      container = null;
    }
  });

  it("marks_check_answered_and_drops_its_draft_when_the_verdict_arrives", async () => {
    const probe: { hook?: AskPollHook } = {};
    function Probe(props: { screen: AskPollScreen }) {
      probe.hook = useAskPoll(props.screen);
      return null;
    }
    const screen: AskPollScreen = {
      api: { getStudyAssistant: () => Promise.resolve(VERDICT_CONVERSATION) },
      askPoll: { current: 0 },
      removed: { current: false },
      shown: { current: 0 },
      setTurns: vi.fn(),
      replaceQuizId: vi.fn(),
      setError: vi.fn(),
      setAskRetry: vi.fn(),
      post: vi.fn(() => Promise.resolve(true)),
    };
    container = document.createElement("div");
    document.body.appendChild(container);
    render(<Probe screen={screen} />, container);
    await flush();

    current().setCheckDraft(CHECK_TURN_ID, "entries leave when full");
    await flush();
    expect(current().checkDrafts[CHECK_TURN_ID]).toBe(
      "entries leave when full",
    );

    await current().pollAnswer(CONVERSATION_ID, ASK_ID, CHECK_TURN_ID);
    await flush();

    expect(current().checkStates[CHECK_TURN_ID]).toBe("answered");
    expect(current().checkDrafts[CHECK_TURN_ID]).toBeUndefined();

    /** The hook as the last render left it. */
    function current(): AskPollHook {
      const hook = probe.hook;
      if (hook === undefined)
        throw new Error("useAskPoll probe did not render");
      return hook;
    }
  });
});
