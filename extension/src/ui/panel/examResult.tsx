import type { JSX } from "preact";
import type { ExamResult } from "../../coreClientTypes";
import { mountPreact } from "../jsx/mount";
import "../jsx/webAwesomeTags";
import { TEXT_COURSE_PAGE, TEXT_EXAM_RESULT } from "../strings";

const [TITLE, KNOWN, NEEDS_PRACTICE, EXPLAIN, OPEN_ITEMS, DONE, LOAD_FAILED] =
  TEXT_EXAM_RESULT;
/** The shared Back label; kept out of TEXT_EXAM_RESULT, which is pinned to the screen inventory. */
const BACK = TEXT_COURSE_PAGE[2];
/** Shown under Done after a refused confirm. Kept out of TEXT_EXAM_RESULT: that array is pinned to the screen inventory. */
const CONFIRM_FAILED = "Could not confirm the result. Press Done to try again.";

/**
 * Props of the exam result screen: the stored result (null when it did not load), optional concept
 * names, and `failed` when the last Done was refused (the result stays on screen).
 */
interface ExamResultProps {
  result: ExamResult | null;
  names?: ReadonlyMap<number, string>;
  failed?: boolean;
  /** True when a listed course covers a wrong concept; the Open course items button is drawn only then. */
  itemsCourse?: boolean;
  /** Message of a refused Open course items; shown under the wrong concepts until the next try. */
  openError?: string;
}

/** The concept ids of the wrong answers of a result, in the order the core lists them. */
export function wrongConceptIds(result: ExamResult): number[] {
  return result.concepts.filter((c) => !c.correct).map((c) => c.concept_id);
}

/**
 * Callbacks of the exam result screen. D58: nothing is marked until the user presses Done;
 * onConfirm gets the ids of the right answers still awaiting confirmation (the only writes).
 * onOpenItems is optional: without it the "Open course items" button is not drawn, and it is drawn only when
 * the props say a listed course covers a wrong concept.
 * onBack is optional: without it the Back button is not drawn; Back leaves the result without marking anything.
 */
export interface ExamResultHandlers {
  onConfirm(conceptIds: number[]): void;
  onOpenItems?(conceptIds: number[]): void;
  onBack?(): void;
}

/** The result body: the known and needs-practice lists, then Done and the refused-confirm notice. */
function ExamResultBody({
  result,
  names,
  failed,
  itemsCourse,
  openError,
  handlers,
}: ExamResultProps & {
  handlers: ExamResultHandlers;
  result: ExamResult;
}): JSX.Element {
  const name = (id: number) => names?.get(id) ?? `#${id}`;
  const right = result.concepts.filter((c) => c.correct);
  const wrong = result.concepts.filter((c) => !c.correct);
  const pending = right.filter((c) => !c.confirmed).map((c) => c.concept_id);
  const wrongIds = wrongConceptIds(result);
  const openItems = handlers.onOpenItems;

  return (
    <>
      {right.length > 0 && (
        <>
          <h3 class="exam-known-heading">{KNOWN}</h3>
          <p class="exam-known-explain">{EXPLAIN}</p>
          <ul class="exam-known">
            {right.map((c) => (
              <li key={c.concept_id}>
                {name(c.concept_id)} <span class="sg known">{KNOWN}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {wrong.length > 0 && (
        <>
          <h3 class="exam-needs-heading">{NEEDS_PRACTICE}</h3>
          <ul class="exam-needs">
            {wrong.map((c) => (
              <li key={c.concept_id}>
                {name(c.concept_id)} <span class="sg learning">{NEEDS_PRACTICE}</span>
              </li>
            ))}
          </ul>
          {openItems !== undefined && itemsCourse === true && (
            <wa-button
              class="btn exam-open-items"
              type="button"
              onClick={() => openItems(wrongIds)}
            >
              {OPEN_ITEMS}
            </wa-button>
          )}
        </>
      )}
      {openError !== undefined && (
        <p class="exam-open-error" role="alert">
          {openError}
        </p>
      )}
      <wa-button
        class="btn exam-done"
        type="button"
        onClick={() => handlers.onConfirm(pending)}
      >
        {DONE}
      </wa-button>
      {failed === true && (
        <p class="exam-confirm-error" role="alert">
          {CONFIRM_FAILED}
        </p>
      )}
    </>
  );
}

/** Exam result screen: the title, then the body, or the load-failed line when no result came back. */
function ExamResultScreen({
  props,
  handlers,
}: {
  props: ExamResultProps;
  handlers: ExamResultHandlers;
}): JSX.Element {
  return (
    <section class="exam-result">
      <h2>{TITLE}</h2>
      {props.result === null ? (
        <p class="exam-result-error">{LOAD_FAILED}</p>
      ) : (
        <ExamResultBody {...props} result={props.result} handlers={handlers} />
      )}
      {handlers.onBack !== undefined && (
        <wa-button
          class="btn back"
          type="button"
          onClick={() => handlers.onBack?.()}
        >
          {BACK}
        </wa-button>
      )}
    </section>
  );
}

/**
 * Exam result: right answers under Known (confirmed by Done), wrong ones under Needs practice
 * with a link to their course items when wired. Wrong concepts stay Learning; nothing is lowered.
 */
export function renderExamResult(
  props: ExamResultProps,
  handlers: ExamResultHandlers,
): HTMLElement {
  return mountPreact(ExamResultScreen, { props, handlers });
}
