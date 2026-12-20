import { describe, expect, it } from "vitest";
import { calibrationApi, pageConceptId } from "../src/cardRequests";
import type { ConceptScanResult } from "../src/conceptScan";

function result(concepts: { conceptId: number | null; state: "new" | "learning" | "known" }[]): ConceptScanResult {
  return {
    blocks: [{ blockId: "1", skipped: false, concepts }],
  } as unknown as ConceptScanResult;
}

describe("pageConceptId", () => {
  it("prefers the first new concept with an id", () => {
    const scan = result([
      { conceptId: 4, state: "known" },
      { conceptId: null, state: "new" },
      { conceptId: 7, state: "new" },
    ]);
    expect(pageConceptId(scan)).toBe(7);
  });

  it("is null when no concept has an id", () => {
    expect(pageConceptId(result([{ conceptId: null, state: "new" }]))).toBeNull();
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
    const out = await api.startStudyCalibration({ concept_id: 7 });
    expect(sent).toEqual([{ type: "panel:studyCalibrationStart", input: { concept_id: 7 } }]);
    expect(out).toEqual({ run_id: 3 });
  });

  it("throws the background error text on a refused reply", async () => {
    const api = calibrationApi({ sendMessage: async () => ({ ok: false, error: "nope" }) });
    await expect(api.answerStudyCalibration(3, { correct: true })).rejects.toThrow("nope");
  });
});
