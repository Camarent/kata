import { describe, expect, it } from "vitest";
import { calibrationApi } from "../src/cardRequests";
import type { ConceptScanResult } from "../src/conceptScan";
import type { GraphPageOut } from "../src/coreClientGraph";
import { matchStudyConcept, type StudyConceptId } from "../src/studyConcept";
import { scanStudyMatch } from "../src/studyConceptId";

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

function result(
  concepts: {
    conceptId: number | null;
    state: "new" | "learning" | "known";
    label: string;
  }[],
): ConceptScanResult {
  return {
    blocks: [{ blockId: "1", skipped: false, concepts }],
  } as unknown as ConceptScanResult;
}

describe("scanStudyMatch", () => {
  it("matches the one new concept with an id", () => {
    const scan = result([
      { conceptId: 4, state: "known", label: "D" },
      { conceptId: null, state: "new", label: "C" },
      { conceptId: 7, state: "new", label: "A" },
    ]);
    expect(scanStudyMatch(scan)).toEqual({ status: "match", conceptId: 7 });
  });

  it("prefers the new concepts over the known ones", () => {
    const scan = result([
      { conceptId: 4, state: "known", label: "D" },
      { conceptId: 7, state: "new", label: "A" },
    ]);
    expect(scanStudyMatch(scan)).toEqual({ status: "match", conceptId: 7 });
  });

  it("uses the known concepts with an id when the page has no new one", () => {
    const scan = result([{ conceptId: 4, state: "known", label: "D" }]);
    expect(scanStudyMatch(scan)).toEqual({ status: "match", conceptId: 4 });
  });

  it("is none when no concept has an id", () => {
    expect(
      scanStudyMatch(result([{ conceptId: null, state: "new", label: "C" }])),
    ).toEqual({ status: "none" });
  });

  it("is none when the page has no concepts", () => {
    expect(scanStudyMatch(result([]))).toEqual({ status: "none" });
  });

  it("is ambiguous when two distinct ids are new", () => {
    const scan = result([
      { conceptId: 7, state: "new", label: "A" },
      { conceptId: 9, state: "new", label: "B" },
    ]);
    expect(scanStudyMatch(scan)).toEqual({ status: "ambiguous" });
  });

  it("is a match when the same id comes twice", () => {
    const scan = result([
      { conceptId: 7, state: "new", label: "A" },
      { conceptId: 7, state: "new", label: "A2" },
    ]);
    expect(scanStudyMatch(scan)).toEqual({ status: "match", conceptId: 7 });
  });

  it("ignores the concepts of a skipped block", () => {
    const scan = {
      blocks: [
        {
          blockId: "1",
          skipped: true,
          concepts: [{ conceptId: 7, state: "new", label: "A" }],
        },
      ],
    } as unknown as ConceptScanResult;
    expect(scanStudyMatch(scan)).toEqual({ status: "none" });
  });
});

describe("calibrationApi", () => {
  it("sends the start message and returns the reply data", async () => {
    const sent: unknown[] = [];
    const api = calibrationApi({
      sendMessage: async (message) => {
        sent.push(message);
        return { ok: true, data: { run_id: 3 } };
      },
    });
    const out = await api.startStudyCalibration({ concept_id: studyId(7) });
    expect(sent).toEqual([
      { type: "panel:studyCalibrationStart", input: { concept_id: 7 } },
    ]);
    expect(out).toEqual({ run_id: 3 });
  });

  it("throws the background error text on a refused reply", async () => {
    const api = calibrationApi({
      sendMessage: async () => ({ ok: false, error: "nope" }),
    });
    await expect(
      api.answerStudyCalibration(3, { correct: true }),
    ).rejects.toThrow("nope");
  });
});
