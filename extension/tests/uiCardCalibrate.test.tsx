import { describe, expect, it, vi } from "vitest";
import { mountPreactRoot } from "../src/ui/jsx/mount";
import {
  CardCalibrate,
  type CalibrationApi,
} from "../src/ui/card/cardCalibrate";
import { CardAssistant, type AssistantApi } from "../src/ui/card/cardAssistant";
import type { StudyCalibrationOut } from "../src/coreClientStudy";
import type { GraphPageOut } from "../src/coreClientGraph";
import { matchStudyConcept } from "../src/studyConcept";
import type { StudyConceptId } from "../src/studyConceptId";
import { studyMessage } from "../src/ui/userMessage";

/** A matched study concept id: the one graph concept named "A" has this id, so the page matches it. */
function studyId(id: number): StudyConceptId {
  const page: GraphPageOut = {
    concepts: [{ id, name: "A", trust: "stored" }],
    contexts: [],
    mentions: [],
    page_key: "p",
    points: [],
  };
  const match = matchStudyConcept(page, ["A"]);
  if (match.status !== "match")
    throw new Error("the test page has one concept named A");
  return match.conceptId;
}

const PROBING_5: StudyCalibrationOut = {
  run_id: 11,
  probe: 5,
  probe_name: "Photosynthesis",
  done: false,
  asked: 0,
  written: [],
};

/** The question text of the probe on screen. */
function questionOf(root: ParentNode): string | null | undefined {
  return root.querySelector(".calibrate-question")?.textContent;
}

const NOOP = (): void => undefined;

/** Flushes pending Preact renders and resolved promises. */
const flush = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

function clickButton(root: ParentNode, label: string): void {
  const found = [...root.querySelectorAll("button")].find(
    (b) => b.textContent === label,
  );
  if (!found) throw new Error(`no button ${label}`);
  found.click();
}

function fakeApi(
  start: CalibrationApi["startStudyCalibration"],
  answer: CalibrationApi["answerStudyCalibration"],
): {
  api: CalibrationApi;
  startSpy: ReturnType<typeof vi.fn>;
  answerSpy: ReturnType<typeof vi.fn>;
} {
  const startSpy = vi.fn(start);
  const answerSpy = vi.fn(answer);
  return {
    api: { startStudyCalibration: startSpy, answerStudyCalibration: answerSpy },
    startSpy,
    answerSpy,
  };
}

describe("CardCalibrate", () => {
  it("starts a run on the page concept and shows the first probe", async () => {
    const { api, startSpy } = fakeApi(
      async () => PROBING_5,
      async () => PROBING_5,
    );
    const root = mountPreactRoot(CardCalibrate, { api, conceptId: studyId(3) });
    clickButton(root, "Start calibration");
    await flush();
    expect(startSpy).toHaveBeenCalledWith({ concept_id: 3 });
    expect(questionOf(root)).toBe('Do you already know "Photosynthesis"?');
    expect(root.querySelector(".calibrate-concept")).toBeNull();
  });

  it("a probe without a name asks about this concept and shows no number", async () => {
    const unnamed: StudyCalibrationOut = { ...PROBING_5, probe: 5, probe_name: null };
    const { api } = fakeApi(
      async () => unnamed,
      async () => unnamed,
    );
    const root = mountPreactRoot(CardCalibrate, { api, conceptId: studyId(3) });
    clickButton(root, "Start calibration");
    await flush();
    expect(questionOf(root)).toBe("Do you already know this concept?");
    expect(root.textContent).not.toContain("5");
  });

  it("an answer sends the yes or no and moves to the next probe", async () => {
    const next: StudyCalibrationOut = {
      run_id: 11,
      probe: 6,
      probe_name: "Osmosis",
      done: false,
      asked: 1,
      written: [],
    };
    const { api, answerSpy } = fakeApi(
      async () => PROBING_5,
      async () => next,
    );
    const root = mountPreactRoot(CardCalibrate, { api, conceptId: studyId(3) });
    clickButton(root, "Start calibration");
    await flush();
    clickButton(root, "Yes, I know it");
    await flush();
    expect(answerSpy).toHaveBeenCalledWith(11, { correct: true });
    expect(questionOf(root)).toBe('Do you already know "Osmosis"?');
    expect(root.querySelector(".calibrate-asked")?.textContent).toBe(
      "Question 2",
    );
  });

  it("a done reply lists the names of the concepts set known", async () => {
    const capped: StudyCalibrationOut = {
      run_id: 11,
      probe: null,
      done: true,
      asked: 3,
      written: [4, 5],
      written_names: ["Photosynthesis", "Osmosis"],
    };
    const { api } = fakeApi(
      async () => PROBING_5,
      async () => capped,
    );
    const root = mountPreactRoot(CardCalibrate, { api, conceptId: studyId(3) });
    clickButton(root, "Start calibration");
    await flush();
    clickButton(root, "No");
    await flush();
    expect(root.querySelector(".calibrate-finish")?.textContent).toBe(
      "Calibration finished. Concepts set known: Photosynthesis, Osmosis.",
    );
    expect(root.querySelector(".calibrate-yes")).toBeNull();
  });

  it("a done reply with nothing written says no concept was set known", async () => {
    const empty: StudyCalibrationOut = {
      run_id: 11,
      probe: null,
      done: true,
      asked: 3,
      written: [],
      written_names: [],
    };
    const { api } = fakeApi(
      async () => PROBING_5,
      async () => empty,
    );
    const root = mountPreactRoot(CardCalibrate, { api, conceptId: studyId(3) });
    clickButton(root, "Start calibration");
    await flush();
    clickButton(root, "No");
    await flush();
    expect(root.querySelector(".calibrate-finish")?.textContent).toBe(
      "Calibration finished. No concept was set known.",
    );
  });

  it("shows the pending state while the answer is graded", async () => {
    let resolveAnswer: (out: StudyCalibrationOut) => void = NOOP;
    const answered = new Promise<StudyCalibrationOut>((resolve) => {
      resolveAnswer = resolve;
    });
    const { api } = fakeApi(
      async () => PROBING_5,
      async () => answered,
    );
    const root = mountPreactRoot(CardCalibrate, { api, conceptId: studyId(3) });
    clickButton(root, "Start calibration");
    await flush();
    clickButton(root, "No");
    await flush();
    expect(root.querySelector(".calibrate-status")?.textContent).toBe(
      "Checking...",
    );
    resolveAnswer({ run_id: 11, probe: 7, probe_name: "Mitosis", done: false, asked: 1, written: [] });
    await flush();
    expect(root.querySelector(".calibrate-status")).toBeNull();
    expect(questionOf(root)).toBe('Do you already know "Mitosis"?');
  });

  it("shows the shared error text when the answer fails", async () => {
    const failure = new Error("core unreachable");
    const { api } = fakeApi(
      async () => PROBING_5,
      async () => {
        throw failure;
      },
    );
    const root = mountPreactRoot(CardCalibrate, { api, conceptId: studyId(3) });
    clickButton(root, "Start calibration");
    await flush();
    clickButton(root, "Yes, I know it");
    await flush();
    expect(root.querySelector(".calibrate-error")?.textContent).toBe(
      studyMessage(failure),
    );
  });
});

describe("CardAssistant Calibrate button", () => {
  const PAGE = {
    pageUrl: "https://example.test/",
    pageTitle: "t",
    selection: "",
  };

  function assistantApiSpies(): {
    api: AssistantApi;
    postSpy: ReturnType<typeof vi.fn>;
  } {
    const startSpy = vi.fn(async () => ({ id: 1 }));
    const postSpy = vi.fn(async () => ({ turns: [] }));
    return {
      api: {
        startStudyAssistant: startSpy,
        postStudyAssistantTurn: postSpy,
      } as unknown as AssistantApi,
      postSpy,
    };
  }

  const hasStart = (root: ParentNode): boolean =>
    [...root.querySelectorAll("button")].some(
      (b) => b.textContent === "Start calibration",
    );

  it("mounts the calibration view and posts no turn when wiring is given", async () => {
    const { api: calApi } = fakeApi(
      async () => PROBING_5,
      async () => PROBING_5,
    );
    const { api, postSpy } = assistantApiSpies();
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => PAGE,
      calibration: () => ({
        kind: "matched",
        api: calApi,
        conceptId: studyId(3),
      }),
      onBack: NOOP,
    });
    clickButton(root, "Calibrate");
    await flush();
    expect(hasStart(root)).toBe(true);
    expect(postSpy).not.toHaveBeenCalled();
  });

  it("reads the wiring at click time, so a later scan enables the view", async () => {
    const { api: calApi } = fakeApi(
      async () => PROBING_5,
      async () => PROBING_5,
    );
    const { api, postSpy } = assistantApiSpies();
    let wired = false;
    const root = mountPreactRoot(CardAssistant, {
      api,
      context: () => PAGE,
      calibration: () =>
        wired
          ? { kind: "matched", api: calApi, conceptId: studyId(3) }
          : undefined,
      onBack: NOOP,
    });
    wired = true;
    clickButton(root, "Calibrate");
    await flush();
    expect(hasStart(root)).toBe(true);
    expect(postSpy).not.toHaveBeenCalled();
  });
});
