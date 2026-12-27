import type { JSX } from "preact";
import type { Schemas } from "../../generated/coreApi";
import { mountPreact } from "../jsx/mount";
import { EXAM_MODE_TEXT, PROPOSAL_ALSO_KNOWN_AS } from "../strings";

/** Why an exam has no proposals; the core's reason, null or absent when it gives none. */
export type ProposalEmptyReason = NonNullable<Schemas["WhyOut"]["reason"]>;

/** The empty-list sentence for each reason; an absent reason draws the generic one. */
const EMPTY_SENTENCE: Record<ProposalEmptyReason, string> = {
  no_questions: EXAM_MODE_TEXT.propEmptyNoQuestions,
  pending: EXAM_MODE_TEXT.propEmptyPending,
  not_analysed: EXAM_MODE_TEXT.propEmptyNotAnalysed,
  no_concepts: EXAM_MODE_TEXT.propEmptyNoConcepts,
};

/**
 * One exam-mode proposal row: its key, its concept name, the state a confirm sets, the concept's aliases
 * (optional; shown as an also-known-as line when non-empty) and the decision already taken, if any.
 */
export interface ExamModeProposalRow {
  key: string;
  name: string;
  target: "known" | "learning";
  aliases?: readonly string[];
  decision: "confirmed" | "dismissed" | null;
}

/** Actions of the exam-mode proposals screen. The panel only reports the choice; core creates nothing here. */
export interface ExamModeProposalsHandlers {
  onConfirm: (key: string) => void;
  onDismiss: (key: string) => void;
}

type ProposalRowProps = ExamModeProposalsHandlers & { row: ExamModeProposalRow };

function ProposalRow({ row, onConfirm, onDismiss }: ProposalRowProps): JSX.Element {
  return (
    <li class="em-proposal">
      <span class="em-prop-name">{row.name}</span>
      {row.aliases !== undefined && row.aliases.length > 0 ? (
        <span class="em-prop-aka">{`${PROPOSAL_ALSO_KNOWN_AS} ${row.aliases.join(", ")}`}</span>
      ) : null}
      <span class="em-prop-sep" aria-hidden="true">·</span>
      {row.target === "known" ? (
        <span class="state em-prop-known">{EXAM_MODE_TEXT.propKnown}</span>
      ) : (
        <span class="state em-prop-needs-practice">{EXAM_MODE_TEXT.propNeedsPractice}</span>
      )}
      <span class="em-prop-actions">
        {row.decision === null ? (
          <>
            <wa-button class="em-prop-confirm" onClick={() => onConfirm(row.key)}>
              {EXAM_MODE_TEXT.propConfirm}
            </wa-button>
            <wa-button class="em-prop-dismiss" onClick={() => onDismiss(row.key)}>
              {EXAM_MODE_TEXT.propDismiss}
            </wa-button>
          </>
        ) : (
          <span class={`em-prop-decision em-prop-${row.decision}`}>
            {row.decision === "confirmed" ? EXAM_MODE_TEXT.propConfirm : EXAM_MODE_TEXT.propDismiss}
          </span>
        )}
      </span>
    </li>
  );
}

function ExamModeProposals({
  rows,
  emptyText,
  onConfirm,
  onDismiss,
}: ExamModeProposalsHandlers & { rows: ExamModeProposalRow[]; emptyText: string }): JSX.Element {
  return (
    <section class="em-proposals">
      {rows.length === 0 ? (
        <p class="em-prop-empty">{emptyText}</p>
      ) : (
        <ul class="em-proposal-list">
          {rows.map((row) => (
            <ProposalRow key={row.key} row={row} onConfirm={onConfirm} onDismiss={onDismiss} />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Exam-mode proposals: one row per proposal with its name and its target label (Known or Needs
 * practice), then Confirm and Dismiss. A row with a decision shows the decision and no buttons; core treats a
 * repeat call as a no-op, so a decided row is never sent again from here.
 * With no rows, the reason picks the empty-list sentence (generic when the reason is absent or null).
 */
export function renderExamModeProposals(
  rows: ExamModeProposalRow[],
  handlers: ExamModeProposalsHandlers,
  reason?: ProposalEmptyReason | null,
): HTMLElement {
  const emptyText = reason ? EMPTY_SENTENCE[reason] : EXAM_MODE_TEXT.propEmptyGeneric;
  return mountPreact(ExamModeProposals, {
    rows,
    emptyText,
    onConfirm: handlers.onConfirm,
    onDismiss: handlers.onDismiss,
  });
}
