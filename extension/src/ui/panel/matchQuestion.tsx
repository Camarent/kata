import type { JSX } from "preact";
import type { MergeReason } from "../../coreClientTypes";
import { Btn } from "../jsx/Btn";
import { TEXT_MATCH } from "../strings";

/** The match block of the scan tab: every merge detail with its Undo button. Open questions are not shown here. */
export function MatchSection({
  merges,
  onUndo,
}: {
  merges: readonly MergeReason[];
  onUndo: (mergeId: number) => void;
}): JSX.Element {
  return (
    <section class="match-section">
      {merges.map((merge) => (
        <MergeReasonRow key={merge.id} merge={merge} onUndo={onUndo} />
      ))}
    </section>
  );
}

/** Merge detail: the quote and the model of one concept merge, with one Undo button; an undone merge shows nothing. */
export function MergeReasonRow({
  merge,
  onUndo,
}: {
  merge: MergeReason;
  onUndo: (mergeId: number) => void;
}): JSX.Element | null {
  if (merge.undone) return null;
  return (
    <div class="merge-reason">
      <p class="merge-quote">{merge.quote ?? ""}</p>
      <p class="merge-model">{merge.model ?? TEXT_MATCH.noModel}</p>
      <Btn label={TEXT_MATCH.undo} onClick={() => onUndo(merge.id)} />
    </div>
  );
}
