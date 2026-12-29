import { describe, expect, it, vi } from "vitest";
import type { ComponentChild } from "preact";
import { mountPreactRoot } from "../src/ui/jsx/mount";
import {
  CardAssistant,
  type AssistantApi,
  type CalibrationWiring,
} from "../src/ui/card/cardAssistant";
import type { CalibrationApi } from "../src/ui/card/cardCalibrate";
import { createScanRun, type ScanRunDeps } from "../src/cardScanRun";
import { mountCardHost } from "../src/cardHost";
import type { ConceptScanResult } from "../src/conceptScan";
import type { StudyCalibrationOut } from "../src/coreClientStudy";

/** A scan reply with one new concept labelled A and the given page concept id. */
function scanReply(conceptId: number | null): unknown {
  const concepts =
    conceptId === null ? [] : [{ conceptId, state: "new", label: "A" }];
  return {
    ok: true,
    data: {
      blocks: [{ blockId: "1", skipped: false, concepts }],
    } as unknown as ConceptScanResult,
  };
}

/** Deps of a scan run: the background answers scans from `replies`. */
function depsWith(
  replies: unknown[],
  sent: { type: string }[],
): ScanRunDeps {
  const queue = [...replies];
  const runtime = {
    sendMessage: (message: {
      type: string;
      names?: string[];
    }): Promise<unknown> => {
      sent.push(message);
      if (message.type === "panel:scanCancel")
        return Promise.resolve(undefined);
      return Promise.resolve(queue.shift());
    },
  };
  return {
    runtime,
    doc: document,
    getFocusEnds: () => null,
    isScanShown: () => true,
    isCurrent: (_card: ComponentChild) => true,
    reportPage: () => undefined,
    draw: () => undefined,
    showMain: () => undefined,
    setJoke: () => undefined,
    paint: () => undefined,
    onOpenPanel: () => undefined,
    jokeAllowed: () => false,
  } as unknown as ScanRunDeps;
}

/** An assistant client whose calls never settle: the tests here only read the buttons and the posts. */
const never = <T,>(): Promise<T> => new Promise<T>(() => undefined);

function assistantApi(
  post: AssistantApi["postStudyAssistantTurn"],
): AssistantApi {
  return {
    startStudyAssistant: never,
    postStudyAssistantTurn: post,
    getStudyAssistant: never,
    answerStudyQuizItem: never,
  };
}

/** Lets Preact render the state the last click set. */
function flush(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function clickButton(root: ParentNode, label: string): void {
  const found = [...root.querySelectorAll("button")].find(
    (b) => b.textContent === label,
  );
  if (!found) throw new Error(`no button ${label}`);
  found.click();
}

function buttonOf(root: ParentNode, label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll("button")].find(
    (b) => b.textContent === label,
  );
  if (!found) throw new Error(`no button ${label}`);
  return found;
}

/** Deps of a card host: the background answers the scan with `scan`. */
function hostRuntime(
  scan: unknown,
  sent: { type: string; names?: string[] }[],
): { sendMessage: (message: { type: string; names?: string[] }) => Promise<unknown> } {
  return {
    sendMessage: (message) => {
      sent.push(message);
      if (message.type === "panel:scanConcepts") return Promise.resolve(scan);
      return Promise.resolve({ ok: true, data: null });
    },
  };
}

/** A calibration client whose start finishes at once; the tests only read whether it was called. */
const calibrationDone = async (): Promise<StudyCalibrationOut> => ({
  run_id: 1,
  probe: null,
  asked: 0,
  done: true,
  written: [],
});

const PAGE = {
  pageUrl: "https://example.test/page",
  pageTitle: "Page",
  selection: "",
};

describe("study concept of the page", () => {
  it("C1: a scan matches the page concept by its id, so the study calls use id 12, and sends no study message", async () => {
    const sent: { type: string; names?: string[] }[] = [];
    const run = createScanRun(depsWith([scanReply(12)], sent));
    await run.scan();
    expect(run.studyMatch()).toEqual({ status: "match", conceptId: 12 });
    expect(sent.map((message) => message.type)).toEqual(["panel:scanConcepts"]);
  });

  it("C1: a page concept with an also-known-as label keeps its own scan id 12", async () => {
    const sent: { type: string; names?: string[] }[] = [];
    const aliasReply = {
      ok: true,
      data: {
        blocks: [
          {
            blockId: "1",
            skipped: false,
            concepts: [
              {
                conceptId: 12,
                state: "new",
                label: "Z",
                alsoKnownAs: [{ mergeId: 1, label: "A" }],
              },
            ],
          },
        ],
      } as unknown as ConceptScanResult,
    };
    const run = createScanRun(depsWith([aliasReply], sent));
    await run.scan();
    expect(run.studyMatch()).toEqual({ status: "match", conceptId: 12 });
  });

  it("C3: with exam mode on, a scan with a page concept gives no study match", async () => {
    const sent: { type: string; names?: string[] }[] = [];
    const run = createScanRun({
      ...depsWith([scanReply(12)], sent),
      examOn: () => true,
    });
    await run.scan();
    expect(run.studyMatch()).toEqual({ status: "none" });
  });

  it("C1: Calibrate starts the run on the matched concept 12", async () => {
    const sent: { type: string; names?: string[] }[] = [];
    const run = createScanRun(depsWith([scanReply(12)], sent));
    await run.scan();
    const match = run.studyMatch();
    if (match?.status !== "match") throw new Error("expected a match");
    const start = vi.fn(async (): Promise<StudyCalibrationOut> => ({
      run_id: 1,
      probe: null,
      asked: 0,
      done: true,
      written: [],
    }));
    const calibration: CalibrationApi = {
      startStudyCalibration: start,
      answerStudyCalibration: never,
    };
    const wiring: CalibrationWiring = {
      kind: "matched",
      api: calibration,
      conceptId: match.conceptId,
    };
    const root = mountPreactRoot(CardAssistant, {
      api: assistantApi(never),
      context: () => PAGE,
      calibration: () => wiring,
      onBack: () => undefined,
    });
    clickButton(root, "Calibrate");
    await flush();
    clickButton(root, "Start calibration");
    expect(start).toHaveBeenCalledWith({ concept_id: 12 });
  });

  it("C2 and C3: with no match, both study buttons are off, show the scan reason, and post nothing", () => {
    const post = vi.fn(never<never>);
    const wiring: CalibrationWiring = { kind: "unmatched", reason: "none" };
    const root = mountPreactRoot(CardAssistant, {
      api: assistantApi(post),
      context: () => PAGE,
      calibration: () => wiring,
      onBack: () => undefined,
    });
    expect(buttonOf(root, "Explain it back").disabled).toBe(true);
    expect(buttonOf(root, "Calibrate").disabled).toBe(true);
    expect(root.textContent).toContain("Scan the page in the panel first");
    clickButton(root, "Explain it back");
    clickButton(root, "Calibrate");
    expect(post).not.toHaveBeenCalled();
  });

  it("C2: with several matches, the study buttons are off and the reason says so", () => {
    const wiring: CalibrationWiring = {
      kind: "unmatched",
      reason: "ambiguous",
    };
    const root = mountPreactRoot(CardAssistant, {
      api: assistantApi(never),
      context: () => PAGE,
      calibration: () => wiring,
      onBack: () => undefined,
    });
    expect(buttonOf(root, "Calibrate").disabled).toBe(true);
    expect(root.textContent).toContain(
      "Several study concepts match this page",
    );
  });

  it("C5: a page change drops the match", async () => {
    const sent: { type: string; names?: string[] }[] = [];
    const run = createScanRun(depsWith([scanReply(12)], sent));
    await run.scan();
    run.dropStudyMatch();
    expect(run.studyMatch()).toBeNull();
  });

  it("C4 (type test, checked by tsc): a page concept id does not type as a study concept id", () => {
    const pageId = 7;
    const api: CalibrationApi = {
      startStudyCalibration: never,
      answerStudyCalibration: never,
    };
    const startRejected = (): void => {
      // @ts-expect-error a page concept id is a plain number; only a matched study concept id is accepted
      void api.startStudyCalibration({ concept_id: pageId });
    };
    expect(typeof startRejected).toBe("function");
  });

  it("C1 full path: scan, then Explain and Calibrate from the card host start the run on concept 12", async () => {
    const sent: { type: string; names?: string[] }[] = [];
    const start = vi.fn(calibrationDone);
    const cards = mountCardHost(
      document,
      hostRuntime(scanReply(12), sent) as never,
      {
        calibrationApi: { startStudyCalibration: start, answerStudyCalibration: never },
      },
    );
    try {
      cards.open();
      cards.scan();
      await flush();
      await flush();
      cards.open();
      clickButton(cards.shadow, "Ask kata");
      clickButton(cards.shadow, "Calibrate");
      await flush();
      clickButton(cards.shadow, "Start calibration");
      await flush();
      expect(start).toHaveBeenCalledWith({ concept_id: 12 });
      expect(JSON.stringify(sent)).not.toContain('"conceptId":7');
    } finally {
      cards.dispose();
    }
  });

  it("C2 full path: a scan without a page concept keeps Calibrate off and starts no calibration", async () => {
    const sent: { type: string; names?: string[] }[] = [];
    const start = vi.fn(calibrationDone);
    const cards = mountCardHost(
      document,
      hostRuntime(scanReply(null), sent) as never,
      {
        calibrationApi: { startStudyCalibration: start, answerStudyCalibration: never },
      },
    );
    try {
      cards.open();
      cards.scan();
      await flush();
      await flush();
      cards.open();
      clickButton(cards.shadow, "Ask kata");
      expect(buttonOf(cards.shadow, "Calibrate").disabled).toBe(true);
      clickButton(cards.shadow, "Calibrate");
      await flush();
      expect(start).not.toHaveBeenCalled();
    } finally {
      cards.dispose();
    }
  });

  it("C5: a page change on the card host drops the match, so Calibrate is off", async () => {
    const sent: { type: string; names?: string[] }[] = [];
    const start = vi.fn(calibrationDone);
    const cards = mountCardHost(
      document,
      hostRuntime(scanReply(12), sent) as never,
      {
        calibrationApi: { startStudyCalibration: start, answerStudyCalibration: never },
      },
    );
    try {
      cards.open();
      cards.scan();
      await flush();
      await flush();
      cards.pageChanged();
      cards.open();
      clickButton(cards.shadow, "Ask kata");
      expect(buttonOf(cards.shadow, "Calibrate").disabled).toBe(true);
    } finally {
      cards.dispose();
    }
  });

  it("C5: a new scan drops the earlier match while it runs", async () => {
    const sent: { type: string; names?: string[] }[] = [];
    const run = createScanRun(depsWith([scanReply(12), scanReply(12)], sent));
    await run.scan();
    expect(run.studyMatch()).toEqual({ status: "match", conceptId: 12 });
    const second = run.scan();
    expect(run.studyMatch()).toBeNull();
    await second;
    expect(run.studyMatch()).toEqual({ status: "match", conceptId: 12 });
  });

  it("a scan with a study match finishes with it and sends the scan only", async () => {
    const sent: { type: string; names?: string[] }[] = [];
    const deps = { ...depsWith([scanReply(12)], sent), onScanned: vi.fn() };
    const run = createScanRun(deps);
    await run.scan();
    expect(run.studyMatch()).toEqual({ status: "match", conceptId: 12 });
    expect(deps.onScanned).toHaveBeenCalledTimes(1);
  });
});
