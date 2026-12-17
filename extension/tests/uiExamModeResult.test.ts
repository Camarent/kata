// @ts-nocheck
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { renderExamModeResult, type ExamModeResultProps } from "../src/ui/panel/examModeResult";
import { SCREENS } from "../src/ui/panel/screens";
import { EXAM_MODE_TEXT, TEXT_EXAM_RESULT_ENTRY } from "../src/ui/strings";

const SAVE_LABEL = TEXT_EXAM_RESULT_ENTRY[7];

/** The approved screen inventory: em-result must carry exactly these texts. */
const INVENTORY: { id: string; text: string[] }[] = JSON.parse(
  readFileSync(join(process.cwd(), "tests/fixtures/screen-inventory.json"), "utf-8"),
);

const RESULT = INVENTORY.find((s) => s.id === "em-result");

const PROPS: ExamModeResultProps = {
  topics: [
    { id: 1, name: "TCP handshake", picked: true },
    { id: 2, name: "DNS caching", picked: false },
  ],
  weakPoints: ["Revisit congestion control", "Practise subnetting"],
  score: "7/10",
  resultDate: "2026-11-20",
  passed: null,
  notAnalysed: 2,
};

function handlers() {
  return { onSave: vi.fn(), onDone: vi.fn() };
}

function labelled(root: HTMLElement, selector: string, text: string): HTMLElement {
  const found = [...root.querySelectorAll<HTMLElement>(selector)].find((n) => n.textContent === text);
  if (!found) throw new Error(`no ${selector} with text ${text}`);
  return found;
}

function buttonWith(root: HTMLElement, label: string): HTMLButtonElement {
  return labelled(root, "button", label) as HTMLButtonElement;
}

describe("exam mode result screen", () => {
  it("is registered under em-result and its inventory texts exist", () => {
    expect(RESULT?.text).toEqual([
      EXAM_MODE_TEXT.resultTitle,
      EXAM_MODE_TEXT.resultTopics,
      EXAM_MODE_TEXT.resultWeak,
      EXAM_MODE_TEXT.resultScore,
      EXAM_MODE_TEXT.resultDate,
      EXAM_MODE_TEXT.resultPassfail,
      EXAM_MODE_TEXT.resultPicked,
    ]);
    expect(typeof SCREENS["em-result"]).toBe("function");
  });

  it("every label equals its inventory string", () => {
    const box = renderExamModeResult(PROPS, handlers());
    expect(box.querySelector("h2")?.textContent).toBe(RESULT?.text[0]);
    expect(box.querySelector(".em-result-topics")?.textContent).toBe(RESULT?.text[1]);
    expect(box.querySelector(".em-result-weak")?.textContent).toBe(RESULT?.text[2]);
    expect(labelled(box, "label", RESULT?.text[3] ?? "").textContent).toBe(RESULT?.text[3]);
    expect(labelled(box, "label", RESULT?.text[4] ?? "").textContent).toBe(RESULT?.text[4]);
    expect(box.querySelector(".em-result-passfail-label")?.textContent).toBe(RESULT?.text[5]);
    expect(box.querySelector(".em-result-picked")?.textContent).toBe(RESULT?.text[6]);
  });

  it("weak points sit under the Suggestions label, never under Topics", () => {
    const box = renderExamModeResult(PROPS, handlers());
    const weakHeading = box.querySelector(".em-result-weak");
    const weakList = box.querySelector(".em-result-weak-list");
    const topicsHeading = box.querySelector(".em-result-topics");
    expect(weakHeading?.nextElementSibling).toBe(weakList);
    expect([...(weakList?.querySelectorAll("li") ?? [])].map((li) => li.textContent)).toEqual(PROPS.weakPoints);
    expect(topicsHeading?.nextElementSibling?.contains(weakList ?? null)).toBe(false);
    expect(topicsHeading?.nextElementSibling?.classList.contains("em-result-topic-list")).toBe(true);
  });

  it("picked topics show the picked-by-hand note; unpicked ones do not", () => {
    const box = renderExamModeResult(PROPS, handlers());
    const boxes = [...box.querySelectorAll<HTMLInputElement>("input[name=topic]")];
    expect(boxes.map((b) => b.checked)).toEqual([true, false]);
    expect(box.querySelectorAll(".em-result-picked")).toHaveLength(1);
  });

  it("no weak points means no Suggestions block", () => {
    const box = renderExamModeResult({ ...PROPS, weakPoints: [] }, handlers());
    expect(box.querySelector(".em-result-weak")).toBeNull();
    expect(box.querySelector(".em-result-weak-list")).toBeNull();
  });

  it("notAnalysed count is carried as data, not shown as text", () => {
    const box = renderExamModeResult(PROPS, handlers());
    expect(box.querySelector<HTMLElement>(".em-result")?.dataset.notAnalysed).toBe("2");
    expect(box.textContent).not.toContain("2");
  });

  it("Save is disabled until pass or fail is chosen, then sends the picked topic ids", () => {
    const h = handlers();
    const box = renderExamModeResult(PROPS, h);
    const save = buttonWith(box, SAVE_LABEL);
    expect(save.disabled).toBe(true);
    const passed = box.querySelector<HTMLInputElement>("input[value=passed]");
    if (!passed) throw new Error("no passed radio");
    passed.checked = true;
    passed.dispatchEvent(new Event("change"));
    expect(save.disabled).toBe(false);
    const dns = box.querySelectorAll<HTMLInputElement>("input[name=topic]")[1];
    dns.checked = true;
    save.click();
    expect(h.onSave).toHaveBeenCalledWith({
      picked_topic_ids: [1, 2],
      score: "7/10",
      result_date: "2026-11-20",
      passed: true,
    });
  });

  it("Save sends the form once: a second click while the save is pending is ignored", async () => {
    const h = { onSave: vi.fn(async () => {}), onDone: vi.fn() };
    const box = renderExamModeResult(PROPS, h);
    const passed = box.querySelector<HTMLInputElement>("input[value=passed]");
    if (!passed) throw new Error("no passed radio");
    passed.checked = true;
    passed.dispatchEvent(new Event("change"));
    const save = buttonWith(box, SAVE_LABEL);
    save.click();
    save.click();
    expect(h.onSave).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(save.disabled).toBe(false));
  });

  it("a rejected save enables Save again and keeps the entered values", async () => {
    const rejecting = async () => {
      throw new Error("core down");
    };
    const h = { onSave: vi.fn(rejecting), onDone: vi.fn() };
    const box = renderExamModeResult(PROPS, h);
    const passed = box.querySelector<HTMLInputElement>("input[value=passed]");
    if (!passed) throw new Error("no passed radio");
    passed.checked = true;
    passed.dispatchEvent(new Event("change"));
    const save = buttonWith(box, SAVE_LABEL);
    save.click();
    await vi.waitFor(() => expect(save.disabled).toBe(false));
    expect(box.querySelector<HTMLInputElement>("input[name=score]")?.value).toBe("7/10");
  });

  it("Done calls onDone and writes nothing", () => {
    const h = handlers();
    const box = renderExamModeResult(PROPS, h);
    buttonWith(box, "Done").click();
    expect(h.onDone).toHaveBeenCalledTimes(1);
    expect(h.onSave).not.toHaveBeenCalled();
  });
});
