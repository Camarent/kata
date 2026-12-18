import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConceptMarkState } from "../src/coreClient";
import { renderExamEntry } from "../src/ui/panel/examEntry";
import { renderExamProposals } from "../src/ui/panel/examProposals";
import { renderSourceAdd, type SourceAddHandlers } from "../src/ui/panel/sourceAdd";
import { renderSourceConfirm } from "../src/ui/panel/sourceConfirm";
import { TEXT_EXAM_RESULT_ENTRY, TEXT_EXAM_RESULT_PROPOSALS, TEXT_SOURCE_ADD, TEXT_SOURCE_CONFIRM_TREE } from "../src/ui/strings";
import { buildTree } from "../src/trackTree";

/** Button with the given visible text inside root; fails the test when there is none. */
function buttonNamed(root: HTMLElement, text: string): HTMLElement {
  const found = [...root.querySelectorAll<HTMLElement>("button, wa-button")].find((b) => b.textContent === text);
  if (found === undefined) throw new Error(`no button "${text}"`);
  return found;
}

/** Text of every element of root matching the selector, in document order. */
function textsOf(root: HTMLElement, selector: string): (string | null)[] {
  return [...root.querySelectorAll(selector)].map((node) => node.textContent);
}

describe("source and exam screens, one test per inventory state", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  describe("add source", () => {
    const [TITLE, PASTE, CHOOSE_FILE, USE_PAGE, USE_COURSE, SUBMIT, CANCEL, READING, FAILED, NOT_TEACHING] = TEXT_SOURCE_ADD;
    const handlers = (): SourceAddHandlers => ({
      onPasteText: vi.fn(),
      onChooseFile: vi.fn(),
      onUsePage: vi.fn(),
      onUseCourse: vi.fn(),
      onAddSource: vi.fn(),
      onCancel: vi.fn(),
    });

    it("idle: title, the four ways to give a source, Add source and Cancel", () => {
      root.append(renderSourceAdd({ status: "idle" }, handlers()));
      expect(textsOf(root, "h2")).toEqual([TITLE]);
      expect(textsOf(root, "wa-button")).toEqual([PASTE, CHOOSE_FILE, USE_PAGE, USE_COURSE, SUBMIT, CANCEL]);
      expect(root.querySelector(".status")).toBeNull();
    });

    it("idle: Paste text shows the paste box under the four options, and no box before it", async () => {
      root.append(renderSourceAdd({ status: "idle" }, handlers()));
      expect(root.querySelector("textarea.paste-text-input")).toBeNull();
      buttonNamed(root, PASTE).click();
      await vi.waitFor(() => expect(root.querySelector("textarea.paste-text-input")).not.toBeNull());
      expect(root.querySelector("textarea.paste-text-input")?.getAttribute("aria-label")).toBe(PASTE);
    });

    it("idle: each option and submit calls its own handler on click only", () => {
      const h = handlers();
      root.append(renderSourceAdd({ status: "idle" }, h));
      buttonNamed(root, PASTE).click();
      buttonNamed(root, CHOOSE_FILE).click();
      buttonNamed(root, USE_PAGE).click();
      buttonNamed(root, USE_COURSE).click();
      buttonNamed(root, SUBMIT).click();
      buttonNamed(root, CANCEL).click();
      expect(h.onPasteText).toHaveBeenCalledTimes(1);
      expect(h.onChooseFile).toHaveBeenCalledTimes(1);
      expect(h.onUsePage).toHaveBeenCalledTimes(1);
      expect(h.onUseCourse).toHaveBeenCalledTimes(1);
      // No text typed: submit sends nothing.
      expect(h.onAddSource).not.toHaveBeenCalled();
      expect(h.onCancel).toHaveBeenCalledTimes(1);
    });

    it("paste text: submit with blank text does not call onAddSource; typed text reaches it", async () => {
      const h = handlers();
      root.append(renderSourceAdd({ status: "idle" }, h));
      buttonNamed(root, PASTE).click();
      // Preact renders the paste box after the click; let that render run.
      await new Promise((resolve) => setTimeout(resolve, 0));
      const box = root.querySelector<HTMLTextAreaElement>("textarea.paste-text-input");
      if (box === null) throw new Error("no paste box");
      box.value = "   ";
      box.dispatchEvent(new Event("input"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      buttonNamed(root, SUBMIT).click();
      expect(h.onAddSource).not.toHaveBeenCalled();
      box.value = "Chapter 1 text";
      box.dispatchEvent(new Event("input"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      buttonNamed(root, SUBMIT).click();
      expect(h.onAddSource).toHaveBeenCalledWith("Chapter 1 text");
    });

    it("reading: shows Reading the source... and keeps the options and submit enabled", () => {
      root.append(renderSourceAdd({ status: "reading" }, handlers()));
      expect(textsOf(root, ".status")).toEqual([READING]);
      expect(buttonNamed(root, SUBMIT).hasAttribute("disabled")).toBe(false);
      expect(buttonNamed(root, PASTE).hasAttribute("disabled")).toBe(false);
      expect(buttonNamed(root, CANCEL).hasAttribute("disabled")).toBe(false);
    });

    it("failed: shows Could not read this source.", () => {
      root.append(renderSourceAdd({ status: "failed" }, handlers()));
      expect(textsOf(root, ".error")).toEqual([FAILED]);
    });

    it("not teaching: shows Nothing here looks like teaching content.", () => {
      root.append(renderSourceAdd({ status: "not-teaching" }, handlers()));
      expect(textsOf(root, ".status")).toEqual([NOT_TEACHING]);
    });
  });

  describe("confirm new topics", () => {
    const [TITLE, NOTE, REMOVE, ADD, CANCEL, FAILED] = TEXT_SOURCE_CONFIRM_TREE;

    // Maths > Fractions > Ratios, Rates; Science > Other > Mixing.
    const tree = buildTree([
      { id: 1, label: "Ratios", topic: "Fractions", area: "Maths" },
      { id: 2, label: "Rates", topic: "Fractions", area: "Maths" },
      { id: 3, label: "Mixing", topic: "Other", area: "Science" },
    ]);
    const handlersOf = () => ({ onRemove: vi.fn(), onAddToTrack: vi.fn(), onCancel: vi.fn() });

    it("nested render: every area, topic and concept row in tree order, then the note, Add to track and Cancel", () => {
      root.append(renderSourceConfirm({ tree, failed: false }, handlersOf()));
      expect(textsOf(root, "h2")).toEqual([TITLE]);
      expect(textsOf(root, ".label")).toEqual(["Maths", "Fractions", "Ratios", "Rates", "Science", "Other", "Mixing"]);
      expect(textsOf(root, "wa-button")).toEqual([REMOVE, REMOVE, REMOVE, REMOVE, REMOVE, REMOVE, REMOVE, ADD, CANCEL]);
      expect(textsOf(root, ".note")).toEqual([NOTE]);
    });

    it("Remove on each row calls onRemove with that row's path; Add to track and Cancel call their handlers", () => {
      const h = handlersOf();
      root.append(renderSourceConfirm({ tree, failed: false }, h));
      const removes = root.querySelectorAll<HTMLButtonElement>(".remove");
      removes[1].click();
      expect(h.onRemove).toHaveBeenLastCalledWith({ level: "topic", area: "Maths", topic: "Fractions" });
      removes[0].click();
      expect(h.onRemove).toHaveBeenLastCalledWith({ level: "area", area: "Maths" });
      removes[3].click();
      expect(h.onRemove).toHaveBeenLastCalledWith({ level: "concept", area: "Maths", topic: "Fractions", conceptId: 2 });
      expect(h.onAddToTrack).not.toHaveBeenCalled();
      buttonNamed(root, ADD).click();
      buttonNamed(root, CANCEL).click();
      expect(h.onAddToTrack).toHaveBeenCalledTimes(1);
      expect(h.onCancel).toHaveBeenCalledTimes(1);
    });

    it("no concept left: Add to track stays enabled, so the pasted text is still sent", () => {
      root.append(renderSourceConfirm({ tree: [], failed: false }, handlersOf()));
      expect(buttonNamed(root, ADD).hasAttribute("disabled")).toBe(false);
    });

    it("concepts left: Add to track is enabled", () => {
      root.append(renderSourceConfirm({ tree, failed: false }, handlersOf()));
      expect(buttonNamed(root, ADD).hasAttribute("disabled")).toBe(false);
    });

    it("failed: shows Could not read this source. and no tree, Add to track disabled", () => {
      root.append(renderSourceConfirm({ tree, failed: true }, handlersOf()));
      expect(textsOf(root, ".error")).toEqual([FAILED]);
      expect(root.querySelector("ul.tree")).toBeNull();
      expect(buttonNamed(root, ADD).hasAttribute("disabled")).toBe(true);
    });

    it("failed with a reason: shows the reason line under the failed line, Add to track still disabled", () => {
      root.append(renderSourceConfirm({ tree, failed: true, reason: "The source could not be read." }, handlersOf()));
      expect(textsOf(root, ".error")).toEqual([FAILED]);
      expect(textsOf(root, "p.reason")).toEqual(["The source could not be read."]);
      expect(buttonNamed(root, ADD).hasAttribute("disabled")).toBe(true);
    });

    it("a label holding a script tag renders as text, not markup", () => {
      const hostile = buildTree([{ id: 4, label: "<script>alert(1)</script>", topic: "T", area: "A" }]);
      root.append(renderSourceConfirm({ tree: hostile, failed: false }, handlersOf()));
      expect(root.querySelector("script")).toBeNull();
      expect(textsOf(root, ".concept .label")).toEqual(["<script>alert(1)</script>"]);
    });
  });

  describe("exam result entry", () => {
    const [TITLE, DATE, PASSED, NOT_PASSED, SCORE, DOMAINS_LABEL, ADD_DOMAIN, SAVE, CANCEL, FAILED] = TEXT_EXAM_RESULT_ENTRY;

    it("idle: title, date, Passed, Not passed, score, optional domain scores, Save result and Cancel", () => {
      root.append(renderExamEntry({ failed: false }, { onSave: vi.fn(async () => {}), onCancel: vi.fn() }));
      expect(textsOf(root, "h2")).toEqual([TITLE]);
      expect(textsOf(root, "label")).toEqual([DATE, PASSED, NOT_PASSED, SCORE]);
      expect(textsOf(root, ".domains-label")).toEqual([DOMAINS_LABEL]);
      expect(textsOf(root, "wa-button")).toEqual([ADD_DOMAIN, SAVE, CANCEL]);
      expect(root.querySelector(".error")?.textContent).toBe("");
    });

    it("Add domain score adds one domain row of name and score inputs", () => {
      root.append(renderExamEntry({ failed: false }, { onSave: vi.fn(async () => {}), onCancel: vi.fn() }));
      buttonNamed(root, ADD_DOMAIN).click();
      expect(root.querySelectorAll(".domains input")).toHaveLength(2);
    });

    it("Save result sends the entered values once", async () => {
      const onSave = vi.fn(async () => {});
      root.append(renderExamEntry({ failed: false }, { onSave, onCancel: vi.fn() }));
      const inputs = root.querySelectorAll<HTMLInputElement>("input");
      const [date, passed, , score] = [inputs[0], inputs[1], inputs[2], inputs[3]];
      date.value = "2026-11-01";
      passed.checked = true;
      score.value = " 82 ";
      buttonNamed(root, SAVE).click();
      await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
      expect(onSave).toHaveBeenCalledWith({ date: "2026-11-01", passed: true, score: "82", domains: [] });
    });

    it("rejected save: shows Could not save the result. and keeps the form", async () => {
      const onSave = vi.fn(async () => {
        throw new Error("down");
      });
      root.append(renderExamEntry({ failed: false }, { onSave, onCancel: vi.fn() }));
      buttonNamed(root, SAVE).click();
      await vi.waitFor(() => expect(root.querySelector(".error")?.textContent).toBe(FAILED));
      expect(buttonNamed(root, SAVE).hasAttribute("disabled")).toBe(false);
      expect(root.querySelectorAll("input")).toHaveLength(4);
    });

    it("failed prop: shows Could not save the result. at once", () => {
      root.append(renderExamEntry({ failed: true }, { onSave: vi.fn(async () => {}), onCancel: vi.fn() }));
      expect(textsOf(root, ".error")).toEqual([FAILED]);
    });
  });

  describe("concepts to review", () => {
    const [TITLE, NOTE, MOVE, KEEP, PICK_BY_HAND, DONE, NO_SCORES, FAILED] = TEXT_EXAM_RESULT_PROPOSALS;
    const proposals = [
      { conceptId: 1, label: "Ratio", domain: "Maths" },
      { conceptId: 2, label: "Rate", domain: "Maths" },
    ];

    it("lists each proposal with Move to Learning and Keep Known, then Done and Pick topics by hand", () => {
      root.append(renderExamProposals({ proposals, failed: false }, { onDone: vi.fn(), onPickByHand: vi.fn() }));
      expect(textsOf(root, "h2")).toEqual([TITLE]);
      expect(textsOf(root, ".note")).toEqual([NOTE]);
      expect(textsOf(root, ".label")).toEqual(["Ratio", "Rate"]);
      expect(textsOf(root, "wa-button")).toEqual([MOVE, KEEP, MOVE, KEEP, DONE, PICK_BY_HAND]);
    });

    it("no mark is applied until Done: choosing Move does not call onDone", () => {
      const onDone = vi.fn();
      root.append(renderExamProposals({ proposals, failed: false }, { onDone, onPickByHand: vi.fn() }));
      root.querySelectorAll<HTMLButtonElement>(".move-to-learning")[0].click();
      expect(onDone).not.toHaveBeenCalled();
    });

    it("Done sends only the rows moved to Learning, Keep Known rows left out", () => {
      const onDone = vi.fn();
      root.append(renderExamProposals({ proposals, failed: false }, { onDone, onPickByHand: vi.fn() }));
      root.querySelectorAll<HTMLButtonElement>(".move-to-learning")[1].click();
      buttonNamed(root, DONE).click();
      expect(onDone).toHaveBeenCalledTimes(1);
      expect(onDone).toHaveBeenCalledWith([{ conceptId: 2, state: "learning" }]);
    });

    it("Done sends every moved row with state learning, a ProposalChoice of the aliased ConceptMarkState", () => {
      const onDone = vi.fn<
        (moves: { conceptId: number; state: Extract<ConceptMarkState, "learning" | "known"> }[]) => void
      >();
      root.append(renderExamProposals({ proposals, failed: false }, { onDone, onPickByHand: vi.fn() }));
      for (const button of root.querySelectorAll<HTMLButtonElement>(".move-to-learning")) button.click();
      buttonNamed(root, DONE).click();
      expect(onDone).toHaveBeenCalledWith([
        { conceptId: 1, state: "learning" },
        { conceptId: 2, state: "learning" },
      ]);
    });

    it("Keep Known after Move reverts the row, so Done sends nothing for it", () => {
      const onDone = vi.fn();
      root.append(renderExamProposals({ proposals, failed: false }, { onDone, onPickByHand: vi.fn() }));
      root.querySelectorAll<HTMLButtonElement>(".move-to-learning")[0].click();
      root.querySelectorAll<HTMLButtonElement>(".keep-known")[0].click();
      buttonNamed(root, DONE).click();
      expect(onDone).toHaveBeenCalledWith([]);
    });

    it("Pick topics by hand calls its handler and applies nothing", () => {
      const h = { onDone: vi.fn(), onPickByHand: vi.fn() };
      root.append(renderExamProposals({ proposals, failed: false }, h));
      buttonNamed(root, PICK_BY_HAND).click();
      expect(h.onPickByHand).toHaveBeenCalledTimes(1);
      expect(h.onDone).not.toHaveBeenCalled();
    });

    it("no domain scores: shows No domain scores were entered. and no rows", () => {
      root.append(renderExamProposals({ proposals: [], failed: false }, { onDone: vi.fn(), onPickByHand: vi.fn() }));
      expect(textsOf(root, ".status")).toEqual([NO_SCORES]);
      expect(root.querySelector("ul")).toBeNull();
    });

    it("failed load: shows Could not load the proposals.", () => {
      root.append(renderExamProposals({ proposals: [], failed: true }, { onDone: vi.fn(), onPickByHand: vi.fn() }));
      expect(textsOf(root, ".error")).toEqual([FAILED]);
    });
  });
});
