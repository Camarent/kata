// @ts-nocheck
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { examModeWiring } from "../src/sidepanelExamMode";
import { renderExamModeProposals, type ExamModeProposalRow } from "../src/ui/panel/examModeProposals";
import { SCREENS } from "../src/ui/panel/screens";
import { EXAM_MODE_TEXT, PROPOSAL_ALSO_KNOWN_AS, TEXT_EM_PROPOSALS } from "../src/ui/strings";
import { EM_CSS } from "../src/ui/panel/emCss";

/** The approved screen inventory: em-proposals must carry exactly these texts. */
const INVENTORY: { id: string; text: string[] }[] = JSON.parse(
  readFileSync(join(process.cwd(), "tests/fixtures/screen-inventory.json"), "utf-8"),
);

const PROPOSALS = INVENTORY.find((s) => s.id === "em-proposals");

const ROWS: ExamModeProposalRow[] = [
  { key: "concept:1", name: "TCP handshake", target: "learning", decision: null },
  { key: "concept:2", name: "DNS caching", target: "learning", decision: null },
  { key: "concept:3", name: "Subnetting", target: "learning", decision: "confirmed" },
  { key: "concept:4", name: "ARP", target: "learning", decision: "dismissed" },
];

function handlers() {
  return { onConfirm: vi.fn(), onDismiss: vi.fn() };
}

function rowFor(root: HTMLElement, name: string): HTMLElement {
  const row = [...root.querySelectorAll<HTMLElement>(".em-proposal")].find(
    (r) => r.querySelector(".em-prop-name")?.textContent === name,
  );
  if (!row) throw new Error(`no row ${name}`);
  return row;
}

describe("exam mode proposals screen", () => {
  it("is registered under em-proposals and its inventory texts are the proposal strings", () => {
    expect(PROPOSALS?.text).toEqual([...TEXT_EM_PROPOSALS]);
    expect(EXAM_MODE_TEXT.propConfirm).toBe(PROPOSALS?.text[0]);
    expect(EXAM_MODE_TEXT.propDismiss).toBe(PROPOSALS?.text[1]);
    expect(EXAM_MODE_TEXT.propNeedsPractice).toBe(PROPOSALS?.text[2]);
    expect(EXAM_MODE_TEXT.propKnown).toBe(PROPOSALS?.text[3]);
    expect(typeof SCREENS["em-proposals"]).toBe("function");
  });

  it("shows each name with the Needs practice label and the Confirm and Dismiss buttons", () => {
    const box = renderExamModeProposals(ROWS, handlers());
    const row = rowFor(box, "TCP handshake");
    expect(row.querySelector(".state")?.textContent).toBe(PROPOSALS?.text[2]);
    expect(row.querySelector(".em-prop-confirm")?.textContent).toBe(PROPOSALS?.text[0]);
    expect(row.querySelector(".em-prop-dismiss")?.textContent).toBe(PROPOSALS?.text[1]);
  });

  it("a Known row shows the Known label and still offers Confirm and Dismiss", () => {
    const box = renderExamModeProposals([{ key: "concept:5", name: "Gateways", target: "known", decision: null }], handlers());
    const row = rowFor(box, "Gateways");
    expect(row.querySelector(".state")?.textContent).toBe(PROPOSALS?.text[3]);
    expect(row.querySelector(".em-prop-confirm")).not.toBeNull();
    expect(row.querySelector(".em-prop-dismiss")).not.toBeNull();
  });

  it("confirm on a Known row sends its key, then the row shows the stored decision", () => {
    const h = handlers();
    const box = renderExamModeProposals([{ key: "concept:5", name: "Gateways", target: "known", decision: null }], h);
    rowFor(box, "Gateways").querySelector<HTMLButtonElement>(".em-prop-confirm")?.click();
    expect(h.onConfirm).toHaveBeenCalledWith("concept:5");
    const decided = renderExamModeProposals(
      [{ key: "concept:5", name: "Gateways", target: "known", decision: "confirmed" }],
      h,
    );
    const after = rowFor(decided, "Gateways");
    expect(after.querySelector("wa-button")).toBeNull();
    expect(after.querySelector(".em-prop-decision")?.textContent).toBe(PROPOSALS?.text[0]);
  });

  it("sets concept names as text, so an image tag with onerror adds no element", () => {
    const hostile = '<img src="x" onerror="window.__pwned = true">';
    const box = renderExamModeProposals([{ key: "concept:6", name: hostile, target: "learning", decision: null }], handlers());
    expect(box.querySelector("img")).toBeNull();
    expect(rowFor(box, hostile).querySelector(".em-prop-name")?.textContent).toBe(hostile);
  });

  it("confirm calls onConfirm once with the row key and nothing else", () => {
    const h = handlers();
    const box = renderExamModeProposals(ROWS, h);
    rowFor(box, "DNS caching").querySelector<HTMLButtonElement>(".em-prop-confirm")?.click();
    expect(h.onConfirm).toHaveBeenCalledTimes(1);
    expect(h.onConfirm).toHaveBeenCalledWith("concept:2");
    expect(h.onDismiss).not.toHaveBeenCalled();
  });

  it("dismiss calls onDismiss once with the row key and nothing else", () => {
    const h = handlers();
    const box = renderExamModeProposals(ROWS, h);
    rowFor(box, "DNS caching").querySelector<HTMLButtonElement>(".em-prop-dismiss")?.click();
    expect(h.onDismiss).toHaveBeenCalledTimes(1);
    expect(h.onDismiss).toHaveBeenCalledWith("concept:2");
    expect(h.onConfirm).not.toHaveBeenCalled();
  });

  it("decided rows show the decision and have no buttons", () => {
    const box = renderExamModeProposals(ROWS, handlers());
    for (const name of ["Subnetting", "ARP"]) {
      const row = rowFor(box, name);
      expect(row.querySelector("wa-button")).toBeNull();
      expect(row.querySelector(".em-prop-decision")).not.toBeNull();
    }
    expect(rowFor(box, "Subnetting").querySelector(".em-prop-decision")?.textContent).toBe(PROPOSALS?.text[0]);
    expect(rowFor(box, "ARP").querySelector(".em-prop-decision")?.textContent).toBe(PROPOSALS?.text[1]);
  });

  it("open rows keep their buttons next to a decided row", () => {
    const box = renderExamModeProposals(ROWS, handlers());
    expect(box.querySelectorAll("wa-button")).toHaveLength(4);
  });

  it("shows the aliases line only when the row has aliases", () => {
    const box = renderExamModeProposals(
      [
        { key: "concept:5", name: "NAT", aliases: ["network address translation"], decision: null },
        { key: "concept:6", name: "MTU", aliases: [], decision: null },
      ],
      handlers(),
    );
    expect(rowFor(box, "NAT").querySelector(".em-prop-aka")?.textContent).toBe(
      `${PROPOSAL_ALSO_KNOWN_AS} network address translation`,
    );
    expect(rowFor(box, "MTU").querySelector(".em-prop-aka")).toBeNull();
  });

  it("puts the state label in its own element after a visible separator element", () => {
    const box = renderExamModeProposals(ROWS, handlers());
    const row = rowFor(box, "TCP handshake");
    const sep = row.querySelector(".em-prop-sep");
    const state = row.querySelector(".em-prop-needs-practice");
    expect(sep).not.toBeNull();
    expect(state).not.toBeNull();
    expect(sep).not.toBe(state);
    expect(sep?.nextElementSibling).toBe(state);
  });

  it("wraps Confirm and Dismiss in an actions container with a wrapping flex rule", () => {
    const box = renderExamModeProposals(ROWS, handlers());
    const row = rowFor(box, "TCP handshake");
    const actions = row.querySelector(".em-prop-actions");
    expect(actions?.querySelector(".em-prop-confirm")).not.toBeNull();
    expect(actions?.querySelector(".em-prop-dismiss")).not.toBeNull();
    expect(EM_CSS).toMatch(/\.em-proposal \.em-prop-actions \{[^}]*flex-wrap: wrap;/);
  });

  it("with no rows and reason no_questions draws the no-questions sentence in p.em-prop-empty", () => {
    const box = renderExamModeProposals([], handlers(), "no_questions");
    expect(box.querySelector(".em-prop-empty")?.textContent).toBe(EXAM_MODE_TEXT.propEmptyNoQuestions);
  });

  it("with no rows and reason pending draws the pending sentence in p.em-prop-empty", () => {
    const box = renderExamModeProposals([], handlers(), "pending");
    expect(box.querySelector(".em-prop-empty")?.textContent).toBe(EXAM_MODE_TEXT.propEmptyPending);
  });

  it("with no rows and reason not_analysed draws the not-analysed sentence in p.em-prop-empty", () => {
    const box = renderExamModeProposals([], handlers(), "not_analysed");
    expect(box.querySelector(".em-prop-empty")?.textContent).toBe(EXAM_MODE_TEXT.propEmptyNotAnalysed);
  });

  it("with no rows and reason no_concepts draws the no-concepts sentence in p.em-prop-empty", () => {
    const box = renderExamModeProposals([], handlers(), "no_concepts");
    expect(box.querySelector(".em-prop-empty")?.textContent).toBe(EXAM_MODE_TEXT.propEmptyNoConcepts);
  });

  it("with no rows and a null or absent reason draws the generic sentence", () => {
    const absent = renderExamModeProposals([], handlers());
    const nulled = renderExamModeProposals([], handlers(), null);
    expect(absent.querySelector(".em-prop-empty")?.textContent).toBe(EXAM_MODE_TEXT.propEmptyGeneric);
    expect(nulled.querySelector(".em-prop-empty")?.textContent).toBe(EXAM_MODE_TEXT.propEmptyGeneric);
  });

  it("the four reason sentences and the generic one are all different", () => {
    const sentences = [
      EXAM_MODE_TEXT.propEmptyGeneric,
      EXAM_MODE_TEXT.propEmptyNoQuestions,
      EXAM_MODE_TEXT.propEmptyPending,
      EXAM_MODE_TEXT.propEmptyNotAnalysed,
      EXAM_MODE_TEXT.propEmptyNoConcepts,
    ];
    expect(new Set(sentences).size).toBe(5);
  });

  it("with rows draws no p.em-prop-empty, whatever the reason", () => {
    const box = renderExamModeProposals(ROWS, handlers(), "pending");
    expect(box.querySelector(".em-prop-empty")).toBeNull();
  });
});

describe("proposals wiring: the reason for an empty list", () => {
  const READY_PREVIEW = {
    title: "Networks",
    questions: [
      {
        position: 0,
        question: "What is TCP?",
        choices: ["A protocol", "A cable"],
        answer: "A protocol",
        picked: "A protocol",
        correct: true,
        concept_ids: [4],
        proposed_names: [],
      },
    ],
  };

  /** Wiring over a fake send; the proposals list and the reason call answer with the given replies. */
  function wiringWith(
    proposalsReply: () => unknown,
    whyReply: () => unknown,
    confirmReply: () => unknown = () => ({ session_id: 9 }),
  ) {
    const state = { session: null, status: { kind: "idle" } };
    const send = vi.fn(async (message: { type: string }) => {
      if (message.type === "panel:examMode:proposals") return proposalsReply();
      if (message.type === "panel:examMode:proposalsWhy") return whyReply();
      if (message.type === "panel:examMode:importStart") return { ticket: 7 };
      if (message.type === "panel:examMode:importPreview") {
        return { status: 200, body: { ticket: 7, status: "ready", preview: READY_PREVIEW } };
      }
      if (message.type === "panel:examMode:importConfirm") return confirmReply();
      return {};
    });
    const wiring = examModeWiring({ state, send, sendMessage: vi.fn(), draw: vi.fn() });
    return { state, send, wiring };
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("after a saved result, an empty list asks for the reason and shows it", async () => {
    const { state, send, wiring } = wiringWith(() => [], () => ({ reason: "pending" }));
    await wiring.handlers.examModeResult.onSave({});
    expect(send.mock.calls.map(([m]) => m.type)).toContain("panel:examMode:proposalsWhy");
    expect(state.examScreen).toMatchObject({ kind: "em-proposals", rows: [], reason: "pending" });
  });

  it("after a saved result, a failed reason call still shows the screen with no reason", async () => {
    const { state, wiring } = wiringWith(
      () => [],
      () => {
        throw new Error("503");
      },
    );
    await wiring.handlers.examModeResult.onSave({});
    expect(state.examScreen).toMatchObject({ kind: "em-proposals", rows: [], reason: null });
  });

  it("after a saved result, a list with rows does not ask for the reason", async () => {
    const row = { key: "k1", concept_id: 4, name: "TCP", target: "known", aliases: [] };
    const { state, send, wiring } = wiringWith(() => [row], () => ({ reason: null }));
    await wiring.handlers.examModeResult.onSave({});
    expect(send.mock.calls.map(([m]) => m.type)).not.toContain("panel:examMode:proposalsWhy");
    expect(state.examScreen).toMatchObject({ kind: "em-proposals" });
    expect(state.examScreen.reason).toBeUndefined();
  });

  it("after an import confirm, an empty list asks for the reason and shows it", async () => {
    const { state, send, wiring } = wiringWith(() => [], () => ({ reason: "no_concepts" }));
    wiring.handlers.examModeImport?.onFile(new File(["What is TCP?"], "exam.txt", { type: "text/plain" }));
    await vi.advanceTimersByTimeAsync(1000);
    wiring.handlers.examModeImport?.onConfirm();
    await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.calls.map(([m]) => m.type)).toContain("panel:examMode:proposalsWhy");
    expect(state.examScreen).toMatchObject({ kind: "em-proposals", rows: [], reason: "no_concepts" });
  });

  /** A reply the test settles by hand, to act while the call is in flight. */
  function deferred() {
    let resolve: (value: unknown) => void = () => {};
    let reject: (reason: unknown) => void = () => {};
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  async function confirmImportedFile(wiring) {
    wiring.handlers.examModeImport?.onFile(new File(["What is TCP?"], "exam.txt", { type: "text/plain" }));
    await vi.advanceTimersByTimeAsync(1000);
    wiring.handlers.examModeImport?.onConfirm();
    await vi.advanceTimersByTimeAsync(0);
  }

  it("a Cancel while the confirm is in flight keeps the screen closed", async () => {
    const confirm = deferred();
    const { state, wiring } = wiringWith(() => [], () => ({ reason: null }), () => confirm.promise);
    await confirmImportedFile(wiring);
    wiring.handlers.examModeImport?.onCancel();
    confirm.resolve({ session_id: 9 });
    await vi.advanceTimersByTimeAsync(0);
    expect(state.examScreen).toBeNull();
  });

  it("a Cancel while the proposals load after a confirm keeps the screen closed", async () => {
    const proposals = deferred();
    const { state, wiring } = wiringWith(() => proposals.promise, () => ({ reason: null }));
    await confirmImportedFile(wiring);
    wiring.handlers.examModeImport?.onCancel();
    proposals.resolve([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.examScreen).toBeNull();
  });

  it("a failed proposals load does not close an import reopened after Cancel", async () => {
    const proposals = deferred();
    const { state, wiring } = wiringWith(() => proposals.promise, () => ({ reason: null }));
    await confirmImportedFile(wiring);
    wiring.handlers.examModeImport?.onCancel();
    wiring.openImport();
    proposals.reject(new Error("503"));
    await vi.advanceTimersByTimeAsync(0);
    expect(state.examScreen).toMatchObject({ kind: "em-import", view: { kind: "choose" } });
  });
});
