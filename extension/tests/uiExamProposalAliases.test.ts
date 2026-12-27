// @ts-nocheck
import { describe, expect, it, vi } from "vitest";
import type { ExamModeProposal, ExamModeResultIn } from "../src/coreClientExamMode";
import type { ConceptAlias } from "../src/coreClientTypes";
import type { PanelMessage } from "../src/messages";
import { examModeWiring, type ExamModeDeps } from "../src/sidepanelExamMode";
import type { PanelState } from "../src/sidepanelState";
import type { ExamModeProposalRow } from "../src/ui/panel/examModeProposals";

const PROPOSALS: ExamModeProposal[] = [
  { key: "concept:1", concept_id: 1, topic_id: null, name: "TCP handshake", decision: null },
  {
    key: "concept:3",
    concept_id: 3,
    topic_id: null,
    name: "Subnetting",
    decision: { decision: "confirmed", concept_id: 3 },
  },
];

const RESULT: ExamModeResultIn = { result_date: "2026-12-13", passed: true, score: "80", picked_topic_ids: [] };

function alias(conceptId: number, text: string): ConceptAlias {
  return { id: conceptId * 10, concept_id: conceptId, alias: text, private: false };
}

/** Saves one result through the wiring and returns the proposal rows the screen then holds. */
async function proposalRowsAfterSave(
  listConceptAliases: ExamModeDeps["listConceptAliases"],
): Promise<ExamModeProposalRow[]> {
  const state: PanelState = { session: null, status: { kind: "idle" } };
  const send = <T>(message: PanelMessage): Promise<T> => {
    // The fake answers the proposals read with PROPOSALS, its why read with no reason, and every other write with nothing.
    const reply: unknown =
      message.type === "panel:examMode:proposals"
        ? PROPOSALS
        : message.type === "panel:examMode:proposalsWhy"
          ? { reason: null }
          : undefined;
    return Promise.resolve(reply as T);
  };
  const wiring = examModeWiring({
    state,
    send,
    sendMessage: () => Promise.reject(new Error("not used in this test")),
    listConceptAliases,
    draw: vi.fn(),
  });
  await wiring.handlers.examModeResult?.onSave(RESULT);
  const screen = state.examScreen;
  if (screen?.kind !== "em-proposals") throw new Error(`expected the proposals screen, got ${screen?.kind}`);
  return screen.rows;
}

describe("exam mode proposals carry concept aliases", () => {
  it("an open row carries the aliases its concept lookup returns", async () => {
    const lookup = vi.fn(async (conceptId: number) => [alias(conceptId, "three-way handshake")]);

    const rows = await proposalRowsAfterSave(lookup);

    expect(rows[0]).toEqual({
      key: "concept:1",
      name: "TCP handshake",
      target: "learning",
      decision: null,
      aliases: ["three-way handshake"],
    });
  });

  it("a failed alias lookup leaves the row with no aliases and the row still shows", async () => {
    const lookup = vi.fn(async (): Promise<ConceptAlias[]> => {
      throw new Error("core unreachable");
    });

    const rows = await proposalRowsAfterSave(lookup);

    expect(rows.map((row) => row.name)).toEqual(["TCP handshake", "Subnetting"]);
    expect(rows[0]?.aliases).toEqual([]);
  });

  it("a decided row is not looked up", async () => {
    const lookup = vi.fn(async (conceptId: number) => [alias(conceptId, "x")]);

    const rows = await proposalRowsAfterSave(lookup);

    expect(lookup.mock.calls).toEqual([[1]]);
    expect(rows[1]?.decision).toBe("confirmed");
    expect(rows[1]?.aliases).toBeUndefined();
  });
});
