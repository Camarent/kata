import { describe, expect, it } from "vitest";
import {
  broadcastMarkDrop,
  type MarkDropTabs,
} from "../src/backgroundMarkDrop";
import {
  handleContentMessage,
  registerContentScript,
  type ContentGate,
} from "../src/content";
import { setConcepts } from "../src/overlayActions";
import { createPageMarks } from "../src/pageMarks";
import { scanBlocks, BLOCK_ATTR } from "../src/scanner";
import {
  clearHighlights,
  STYLE_ID,
  type HighlightResult,
} from "../src/highlight";
import { queryAllDeep, queryDeep } from "./helpers/shadow";
import type { ScanConceptItem } from "../src/coreClientTypes";
import type {
  ContentMessage,
  PanelMessage,
  PanelReply,
  RuntimeLike,
} from "../src/messages";
import { createOverlayHost, type OverlayHost } from "../src/overlayHost";
import { createLastActionStore } from "../src/ui/undo";

const LONG = "This paragraph has plenty of readable words in it.";
const TOPIC = { id: 1, category: "ts", label: "Generics" };
const OPEN: ContentGate = {
  highlightAllowed: () => true,
  overlayAllowed: () => false,
  jokeAllowed: () => false,
  quizPinAllowed: () => false,
};
const CLOSED: ContentGate = {
  highlightAllowed: () => false,
  overlayAllowed: () => false,
  jokeAllowed: () => false,
  quizPinAllowed: () => false,
};

function concept(word: string, conceptId: number | null): ScanConceptItem {
  return {
    word,
    conceptId,
    label: word,
    definition: "",
    state: "new",
    candidates: [],
  };
}

/** One block with the given concepts; the result stays on the block the scanner marked first. */
function resultFor(
  blockId: string,
  concepts: ScanConceptItem[],
): HighlightResult {
  return { blockId, topic: TOPIC, known: true, concepts };
}

function docWithConcept(): { doc: Document; blockId: string } {
  const doc = new DOMParser().parseFromString(
    `<p>${LONG} Generics help here.</p>`,
    "text/html",
  );
  scanBlocks(doc);
  const blockId =
    doc.querySelector(`[${BLOCK_ATTR}]`)?.getAttribute(BLOCK_ATTR) ?? "";
  return { doc, blockId };
}

function spansOf(doc: Document, conceptId: number): number {
  return doc.querySelectorAll(`[data-kata-concept="${conceptId}"]`).length;
}

describe("page marks keep the last results and the dropped concepts", () => {
  it("drops a dropped concept from what is drawn", () => {
    const marks = createPageMarks();
    marks.set([resultFor("b1", [concept("Generics", 7), concept("words", 3)])]);
    marks.drop(7);
    expect(marks.current()[0]?.concepts?.map((item) => item.conceptId)).toEqual(
      [3],
    );
  });

  it("does not bring a dropped concept back when a later highlight lists it", () => {
    const marks = createPageMarks();
    marks.drop(7);
    marks.set([resultFor("b1", [concept("Generics", 7)])]);
    expect(marks.current()[0]?.concepts).toEqual([]);
  });

  it("shows an allowed concept again", () => {
    const marks = createPageMarks();
    marks.set([resultFor("b1", [concept("Generics", 7)])]);
    marks.drop(7);
    marks.allow(7);
    expect(marks.current()[0]?.concepts?.map((item) => item.conceptId)).toEqual(
      [7],
    );
  });

  it("empties the kept results on clear", () => {
    const marks = createPageMarks();
    marks.set([resultFor("b1", [concept("Generics", 7)])]);
    marks.clear();
    expect(marks.current()).toEqual([]);
  });
});

/** A tabs fake that records every message sent to a tab. */
function fakeTabs(tabIds: number[]): {
  tabs: MarkDropTabs;
  sent: { tabId: number; message: ContentMessage }[];
} {
  const sent: { tabId: number; message: ContentMessage }[] = [];
  const tabs: MarkDropTabs = {
    query: async () => tabIds.map((id) => ({ id })),
    sendMessage: async (tabId, message) => {
      sent.push({ tabId, message });
    },
  };
  return { tabs, sent };
}

const OK: PanelReply = { ok: true };

describe("a successful concept action tells every open tab", () => {
  it("sends mark:drop to every tab after an ignore", async () => {
    const { tabs, sent } = fakeTabs([1, 2]);
    await broadcastMarkDrop(
      tabs,
      { type: "panel:ignoreConcept", conceptId: 7 },
      OK,
    );
    expect(sent).toEqual([
      { tabId: 1, message: { type: "mark:drop", conceptId: 7 } },
      { tabId: 2, message: { type: "mark:drop", conceptId: 7 } },
    ]);
  });

  it("sends mark:drop after a delete", async () => {
    const { tabs, sent } = fakeTabs([4]);
    await broadcastMarkDrop(
      tabs,
      { type: "panel:deleteConcept", conceptId: 9 },
      OK,
    );
    expect(sent).toEqual([
      { tabId: 4, message: { type: "mark:drop", conceptId: 9 } },
    ]);
  });

  it("sends mark:allow after an unignore", async () => {
    const { tabs, sent } = fakeTabs([5]);
    await broadcastMarkDrop(
      tabs,
      { type: "panel:unignoreConcept", conceptId: 7 },
      OK,
    );
    expect(sent).toEqual([
      { tabId: 5, message: { type: "mark:allow", conceptId: 7 } },
    ]);
  });

  it("sends nothing when the core refused the action", async () => {
    const { tabs, sent } = fakeTabs([1]);
    const refused: PanelReply = { ok: false, error: "core down" };
    await broadcastMarkDrop(
      tabs,
      { type: "panel:ignoreConcept", conceptId: 7 },
      refused,
    );
    expect(sent).toEqual([]);
  });

  it("sends nothing for a panel message that is not a concept action", async () => {
    const { tabs, sent } = fakeTabs([1]);
    const other: PanelMessage = { type: "panel:ignored" };
    await broadcastMarkDrop(tabs, other, OK);
    expect(sent).toEqual([]);
  });
});

describe("mark:drop redraws the page without the dropped concept", () => {
  it("removes the concept spans from the page and keeps the other concepts", () => {
    const { doc, blockId } = docWithConcept();
    const marks = createPageMarks();
    const results = [
      resultFor(blockId, [concept("Generics", 7), concept("words", 3)]),
    ];
    handleContentMessage(
      { type: "highlight", results },
      doc,
      undefined,
      OPEN,
      marks,
    );
    expect(spansOf(doc, 7)).toBeGreaterThan(0);
    handleContentMessage(
      { type: "mark:drop", conceptId: 7 },
      doc,
      undefined,
      OPEN,
      marks,
    );
    expect(spansOf(doc, 7)).toBe(0);
    expect(spansOf(doc, 3)).toBeGreaterThan(0);
  });

  it("does not bring the concept back when a later highlight lists it", () => {
    const { doc, blockId } = docWithConcept();
    const marks = createPageMarks();
    handleContentMessage(
      { type: "mark:drop", conceptId: 7 },
      doc,
      undefined,
      OPEN,
      marks,
    );
    handleContentMessage(
      {
        type: "highlight",
        results: [resultFor(blockId, [concept("Generics", 7)])],
      },
      doc,
      undefined,
      OPEN,
      marks,
    );
    expect(spansOf(doc, 7)).toBe(0);
  });

  it("leaves the page alone when exam mode is on", () => {
    const { doc, blockId } = docWithConcept();
    const marks = createPageMarks();
    handleContentMessage(
      {
        type: "highlight",
        results: [resultFor(blockId, [concept("Generics", 7)])],
      },
      doc,
      undefined,
      OPEN,
      marks,
    );
    handleContentMessage(
      { type: "mark:drop", conceptId: 7 },
      doc,
      undefined,
      CLOSED,
      marks,
    );
    expect(spansOf(doc, 7)).toBeGreaterThan(0);
  });

  it("re-attaches the overlay after mark:drop, with the dropped concept left out", () => {
    const { doc, blockId } = docWithConcept();
    const marks = createPageMarks();
    const attached: HighlightResult[][] = [];
    const overlay: OverlayHost = {
      attach: (_doc, results) => {
        attached.push(results);
      },
      clear: () => undefined,
    };
    const gate: ContentGate = {
      highlightAllowed: () => true,
      overlayAllowed: () => true,
      jokeAllowed: () => false,
      quizPinAllowed: () => false,
    };
    handleContentMessage(
      {
        type: "highlight",
        results: [
          resultFor(blockId, [concept("Generics", 7), concept("words", 3)]),
        ],
      },
      doc,
      overlay,
      gate,
      marks,
    );
    handleContentMessage(
      { type: "mark:drop", conceptId: 7 },
      doc,
      overlay,
      gate,
      marks,
    );
    expect(attached).toHaveLength(2);
    expect(attached[1]?.[0]?.concepts?.map((item) => item.conceptId)).toEqual([
      3,
    ]);
  });

  it("redraws the block menu row and the quiz pin without the dropped concept", () => {
    document.body.innerHTML = `<p>${LONG} Generics help here.</p>`;
    scanBlocks(document);
    const block = document.querySelector<HTMLElement>(`[${BLOCK_ATTR}]`);
    if (block === null) throw new Error("block missing");
    const blockId = block.getAttribute(BLOCK_ATTR) ?? "";
    const marks = createPageMarks();
    const runtime: RuntimeLike = {
      onMessage: { addListener: () => undefined },
      sendMessage: async () => ({ ok: true }),
    };
    const overlay = createOverlayHost(runtime);
    const gate: ContentGate = {
      highlightAllowed: () => true,
      overlayAllowed: () => true,
      jokeAllowed: () => false,
      quizPinAllowed: () => true,
    };
    const rowLabels = (): (string | null)[] => {
      block.dispatchEvent(new MouseEvent("mouseover"));
      const menu = queryDeep(document, "#kata-block-menu-host") as Element | null;
      return Array.from(
        menu?.shadowRoot?.querySelectorAll(".concept-row .menu-note") ?? [],
        (note) => note.textContent,
      );
    };
    const pins = (): number =>
      queryAllDeep(document, ".kata-quiz-pin").length;
    try {
      // Two new concepts is the pin minimum: dropping one must take the pin away.
      handleContentMessage(
        {
          type: "highlight",
          results: [
            resultFor(blockId, [concept("Generics", 7), concept("words", 3)]),
          ],
        },
        document,
        overlay,
        gate,
        marks,
      );
      expect(rowLabels()).toEqual(["Generics", "words"]);
      expect(pins()).toBe(1);
      handleContentMessage(
        { type: "mark:drop", conceptId: 7 },
        document,
        overlay,
        gate,
        marks,
      );
      expect(rowLabels()).toEqual(["words"]);
      expect(pins()).toBe(0);
    } finally {
      overlay.clear();
      clearHighlights(document);
      document.body.innerHTML = "";
    }
  });

  it("adds no highlight styles when mark:drop reaches a tab with no results", () => {
    const { doc } = docWithConcept();
    handleContentMessage(
      { type: "mark:drop", conceptId: 7 },
      doc,
      undefined,
      OPEN,
      createPageMarks(),
    );
    expect(doc.getElementById(STYLE_ID)).toBeNull();
    expect(doc.adoptedStyleSheets ?? []).toHaveLength(0);
  });
});

describe("a redraw keeps the states the user set on the page", () => {
  it("keeps a set word known after another concept is dropped", () => {
    const { doc, blockId } = docWithConcept();
    const marks = createPageMarks();
    const store = createLastActionStore();
    const runtime: RuntimeLike = {
      onMessage: { addListener: () => undefined },
      sendMessage: async () => ({ ok: true }),
    };
    const overlay = createOverlayHost(runtime, undefined, () => false, store);
    const gate: ContentGate = {
      highlightAllowed: () => true,
      overlayAllowed: () => true,
      jokeAllowed: () => false,
      quizPinAllowed: () => false,
    };
    const results = [
      resultFor(blockId, [concept("Generics", 7), concept("words", 3)]),
    ];
    // Wired as registerContentScript wires it: a menu change reaches the marks through the user-state channel.
    store.onUserState((conceptId, state) => marks.setState(conceptId, state));
    store.seed(7, "known");
    handleContentMessage(
      { type: "highlight", results },
      doc,
      overlay,
      gate,
      marks,
    );
    handleContentMessage(
      { type: "mark:drop", conceptId: 3 },
      doc,
      overlay,
      gate,
      marks,
    );
    expect(
      doc.querySelector(`[data-kata-concept="7"]`)?.getAttribute("data-state"),
    ).toBe("known");
    expect(store.stateOf(7)).toBe("known");
  });

  it("a later highlight draws its own state, not the scan state the page was seeded with", () => {
    const { doc, blockId } = docWithConcept();
    const marks = createPageMarks();
    const store = createLastActionStore();
    const runtime: RuntimeLike = {
      onMessage: { addListener: () => undefined },
      sendMessage: async () => ({ ok: true }),
    };
    const overlay = createOverlayHost(runtime, undefined, () => false, store);
    const gate: ContentGate = {
      highlightAllowed: () => true,
      overlayAllowed: () => true,
      jokeAllowed: () => false,
      quizPinAllowed: () => false,
    };
    const first = [
      resultFor(blockId, [{ ...concept("Generics", 7), state: "new" }]),
    ];
    const second = [
      resultFor(blockId, [{ ...concept("Generics", 7), state: "known" }]),
    ];
    handleContentMessage(
      { type: "highlight", results: first },
      doc,
      overlay,
      gate,
      marks,
    );
    handleContentMessage(
      { type: "highlight", results: second },
      doc,
      overlay,
      gate,
      marks,
    );
    expect(
      doc.querySelector(`[data-kata-concept="7"]`)?.getAttribute("data-state"),
    ).toBe("known");
  });

  it("a menu state reaches the marks through the real registerContentScript wiring", () => {
    const { doc, blockId } = docWithConcept();
    const store = createLastActionStore();
    let listener:
      | ((
          message: unknown,
          sender: unknown,
          respond: (value: unknown) => void,
        ) => boolean | void)
      | undefined;
    const runtime: RuntimeLike = {
      onMessage: {
        addListener(l) {
          listener = l;
        },
      },
      sendMessage: async () => ({ ok: true }),
    };
    const gate: ContentGate = {
      highlightAllowed: () => true,
      overlayAllowed: () => true,
      jokeAllowed: () => false,
      quizPinAllowed: () => false,
    };
    registerContentScript(runtime, doc, undefined, gate, store);
    setConcepts(runtime, store, [7], "known");
    listener?.(
      {
        type: "highlight",
        results: [
          resultFor(blockId, [{ ...concept("Generics", 7), state: "new" }]),
        ],
      },
      {},
      () => undefined,
    );
    expect(
      doc.querySelector(`[data-kata-concept="7"]`)?.getAttribute("data-state"),
    ).toBe("known");
  });
});
