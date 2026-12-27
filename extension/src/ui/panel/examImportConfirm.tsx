import type { JSX } from "preact";
import { mountPreact } from "../jsx/mount";
import { EXAM_MODE_TEXT } from "../strings";

/** One parsed question on the confirmation screen; `kept` is the untick state. */
interface ImportQuestionRow {
  position: number;
  question: string;
  choices: readonly string[];
  answer: string;
  picked: string;
  correct: boolean;
  kept: boolean;
}

/** One concept on the confirmation screen: a new name or an existing concept the answers match. Listed only: core saves concepts itself. */
interface ImportConceptRow {
  key: string;
  label: string;
  kind: "new" | "updated";
}

/** The import screen's states: choose a file, wait for the preview, show the preview, or show an error. */
export type ExamImportConfirmProps =
  | { kind: "choose" }
  | { kind: "pending" }
  | {
      kind: "ready";
      title: string;
      questions: ImportQuestionRow[];
      concepts: ImportConceptRow[];
      /** A failed confirm sets this line; the preview and its ticket stay on screen. */
      error?: string;
    }
  | { kind: "error"; message: string };

/** Actions of the import screen. The panel only reports the choice: nothing is saved before onConfirm. */
export interface ExamImportConfirmHandlers {
  onFile: (file: File) => void;
  onKeep: (position: number) => void;
  onConfirm: () => void;
  onCancel: () => void;
}

function Untick({
  checked,
  onToggle,
  label,
}: {
  checked: boolean;
  onToggle: () => void;
  label: string;
}): JSX.Element {
  return (
    <label class="em-import-keep">
      <input type="checkbox" checked={checked} onChange={onToggle} /> {label}
    </label>
  );
}

function QuestionItem({
  row,
  onKeep,
}: {
  row: ImportQuestionRow;
  onKeep: (position: number) => void;
}): JSX.Element {
  return (
    <li class="em-import-question">
      <Untick
        checked={row.kept}
        label={EXAM_MODE_TEXT.importKeep}
        onToggle={() => onKeep(row.position)}
      />
      <div class="em-import-text">{row.question}</div>
      <ul class="em-import-choices">
        {row.choices.map((choice, index) => (
          <li key={index}>{choice}</li>
        ))}
      </ul>
      <div class="em-import-answer">{row.answer}</div>
      {row.picked === "" ? null : (
        <div class="em-import-picked">{row.picked}</div>
      )}
      {row.answer === "" ? (
        <span class="em-import-mark em-import-unknown">
          {EXAM_MODE_TEXT.importUnknown}
        </span>
      ) : row.picked === "" ? (
        <span class="em-import-mark em-import-unsure">
          {EXAM_MODE_TEXT.importUnsure}
        </span>
      ) : (
        <span
          class={`em-import-mark em-import-${row.correct ? "right" : "wrong"}`}
        >
          {row.correct ? EXAM_MODE_TEXT.importRight : EXAM_MODE_TEXT.importWrong}
        </span>
      )}
    </li>
  );
}

function ConceptItem({ row }: { row: ImportConceptRow }): JSX.Element {
  return <li class={`em-import-concept em-import-${row.kind}`}>{row.label}</li>;
}

function ExamImportConfirm(
  props: ExamImportConfirmProps & ExamImportConfirmHandlers,
): JSX.Element {
  const { onFile, onKeep, onConfirm, onCancel } = props;
  if (props.kind === "choose") {
    return (
      <section class="em-import">
        <label class="em-import-choose">
          {EXAM_MODE_TEXT.importChoose}
          <input
            type="file"
            accept=".txt,.md,text/plain,text/markdown"
            onChange={(event) => {
              const file =
                event.currentTarget instanceof HTMLInputElement
                  ? event.currentTarget.files?.[0]
                  : undefined;
              if (file !== undefined) onFile(file);
            }}
          />
        </label>
      </section>
    );
  }
  if (props.kind === "pending") {
    return (
      <section class="em-import">
        <p class="em-import-pending">{EXAM_MODE_TEXT.importPending}</p>
      </section>
    );
  }
  if (props.kind === "error") {
    return (
      <section class="em-import">
        <p class="em-import-error">{props.message}</p>
      </section>
    );
  }
  return (
    <section class="em-import">
      <h3 class="em-import-title">
        {props.title || EXAM_MODE_TEXT.importTitle}
      </h3>
      <ul class="em-import-questions">
        {props.questions.map((row) => (
          <QuestionItem key={row.position} row={row} onKeep={onKeep} />
        ))}
      </ul>
      <h4>{EXAM_MODE_TEXT.importNewConcepts}</h4>
      <ul class="em-import-concepts">
        {props.concepts
          .filter((row) => row.kind === "new")
          .map((row) => (
            <ConceptItem key={row.key} row={row} />
          ))}
      </ul>
      <h4>{EXAM_MODE_TEXT.importUpdated}</h4>
      <ul class="em-import-concepts">
        {props.concepts
          .filter((row) => row.kind === "updated")
          .map((row) => (
            <ConceptItem key={row.key} row={row} />
          ))}
      </ul>
      {props.error ? <p class="em-import-error">{props.error}</p> : null}
      <wa-button class="em-import-confirm" onClick={() => onConfirm()}>
        {EXAM_MODE_TEXT.importConfirm}
      </wa-button>
      <wa-button class="em-import-cancel" onClick={() => onCancel()}>
        {EXAM_MODE_TEXT.importCancel}
      </wa-button>
    </section>
  );
}

/**
 * The exam file import screen: a file chooser, a wait line, the parsed questions with a right or wrong mark
 * and an untick control each, the new and updated concepts as a list, then Confirm and Cancel. All text is rendered as text.
 */
export function renderExamImportConfirm(
  props: ExamImportConfirmProps,
  handlers: ExamImportConfirmHandlers,
): HTMLElement {
  return mountPreact(ExamImportConfirm, { ...props, ...handlers });
}
