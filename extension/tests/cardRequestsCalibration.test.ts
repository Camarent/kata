import { describe, expect, it } from "vitest";
import { calibrationApi, pageConceptNames } from "../src/cardRequests";
import type { ConceptScanResult } from "../src/conceptScan";
import type { GraphPageOut } from "../src/coreClientGraph";
import { matchStudyConcept, type StudyConceptId } from "../src/studyConcept";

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

describe("pageConceptNames", () => {
  it("names the first new concept with an id", () => {
    const scan = result([
      { conceptId: 4, state: "known", label: "D" },
      { conceptId: null, state: "new", label: "C" },
      { conceptId: 7, state: "new", label: "A" },
    ]);
    expect(pageConceptNames(scan)).toEqual(["A"]);
  });

  it("is empty when no concept has an id", () => {
    expect(
      pageConceptNames(result([{ conceptId: null, state: "new", label: "C" }])),
    ).toEqual([]);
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
