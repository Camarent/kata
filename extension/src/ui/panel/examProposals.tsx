import type { JSX } from "preact";
import { useState } from "preact/hooks";
import type { ConceptMark } from "../../coreClientTypes";
import { mountPreact } from "../jsx/mount";
import "../jsx/webAwesomeTags";
import { TEXT_EXAM_RESULT_PROPOSALS } from "../strings";

const [TITLE, NOTE, MOVE, KEEP, PICK_BY_HAND, DONE, NO_SCORES, FAILED] = TEXT_EXAM_RESULT_PROPOSALS;

/** One proposed concept to review after an exam, with its domain label. */
export interface ReviewProposal {
  conceptId: number;
  label: string;
  domain: string;
}

/** The choice of one proposal: move it to Learning or keep it Known. */
export type ProposalChoice = Extract<ConceptMark["state"], "learning" | "known">;

/** Props of the concepts-to-review screen. */
export interface ExamProposalsProps {
  proposals: ReviewProposal[];
  failed: boolean;
}

/** Actions of the concepts-to-review screen. Only onDone changes any mark. */
export interface ExamProposalsHandlers {
  onDone: (moves: { conceptId: number; state: ProposalChoice }[]) => void;
  onPickByHand: () => void;
}

/**
 * Concepts to review: one row per proposal with Move to Learning and Keep Known. Keep Known is the
 * default. Clicking a choice only changes the row; no mark is applied until Done, which sends the
 * whole list of choices once. With no domain scores the screen shows "No domain scores were
 * entered."; a failed load shows "Could not load the proposals.".
 */
export function renderExamProposals(props: ExamProposalsProps, handlers: ExamProposalsHandlers): HTMLElement {
  return mountPreact(ExamProposalsScreen, { props, handlers });
}

/** The proposals screen: the title, then the list with Done, or one status line; Pick by hand always. */
function ExamProposalsScreen({
  props,
  handlers,
}: {
  props: ExamProposalsProps;
  handlers: ExamProposalsHandlers;
}): JSX.Element {
  const [choices] = useState(
    () => new Map<number, ProposalChoice>(props.proposals.map((p): [number, ProposalChoice] => [p.conceptId, "known"])),
  );
  return (
    <section class="exam-proposals">
      <h2>{TITLE}</h2>
      {props.failed ? (
        <p class="status error">{FAILED}</p>
      ) : props.proposals.length === 0 ? (
        <p class="status">{NO_SCORES}</p>
      ) : (
        <>
          <p class="note">{NOTE}</p>
          <ul>
            {props.proposals.map((proposal) => (
              <li key={proposal.conceptId} class="proposal">
                <span class="label">{proposal.label}</span>
                <span class="domain">{proposal.domain}</span>
                <wa-button
                  class="btn move-to-learning"
                  type="button"
                  onClick={() => choices.set(proposal.conceptId, "learning")}
                >
                  {MOVE}
                </wa-button>
                <wa-button
                  class="btn keep-known"
                  type="button"
                  onClick={() => choices.set(proposal.conceptId, "known")}
                >
                  {KEEP}
                </wa-button>
              </li>
            ))}
          </ul>
          <wa-button
            class="btn done"
            type="button"
            onClick={() => handlers.onDone(collectMoves(props.proposals, choices))}
          >
            {DONE}
          </wa-button>
        </>
      )}
      <wa-button class="btn pick-by-hand" type="button" onClick={() => handlers.onPickByHand()}>
        {PICK_BY_HAND}
      </wa-button>
    </section>
  );
}

/** The choices that move a concept to Learning, in proposal order. Keep Known rows are left out. */
function collectMoves(
  proposals: ReviewProposal[],
  choices: Map<number, ProposalChoice>,
): { conceptId: number; state: ProposalChoice }[] {
  return proposals
    .filter((p) => choices.get(p.conceptId) === "learning")
    .map((p) => ({ conceptId: p.conceptId, state: "learning" as const }));
}
