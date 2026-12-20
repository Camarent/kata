import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { userMessage } from "./userMessage";

/**
 * Shared study turn views: the explain-back turn and the quiz turn. The card and the panel both mount them.
 * They hold no client: the caller passes the submit callback and the graded result as props.
 */

/** Sends one typed answer to the core; resolves once the core accepted it, rejects with the failure. */
export type TurnSubmit = (input: string) => Promise<void>;

/** The graded explain-back result: the points covered and missed, the follow-up question and the point quote. */
export interface ExplainBackGrade {
  readonly covered: readonly string[];
  readonly missed: readonly string[];
  readonly followUp: string | null;
  readonly quote: string;
}

/** The graded quiz answer: the verdict and the point quote. */
export interface QuizGrade {
  readonly verdict: string;
  readonly quote: string;
}

export interface ExplainBackTurnProps {
  /** The graded result, or null before the answer is graded. */
  readonly grade: ExplainBackGrade | null;
  readonly submit: TurnSubmit;
}

export interface QuizTurnProps {
  readonly question: string;
  /** The graded result, or null before the answer is graded. */
  readonly grade: QuizGrade | null;
  readonly submit: TurnSubmit;
  readonly onNext: () => void;
}

type SubmitStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "sending" }
  | { readonly kind: "failed"; readonly message: string };

/**
 * Turn styles, built only from the TOKENS_CSS custom properties so the views follow the panel and card
 * theme. Each view renders this once, so the rules reach wherever the views are mounted.
 */
export const STUDY_TURN_CSS = `
.study-turn { display: flex; flex-direction: column; gap: var(--gap); color: var(--color-text); font-family: var(--font-body); font-size: var(--type-item-size); line-height: var(--type-item-line); }
.study-turn-question { margin: 0; font-size: var(--type-title-size); font-weight: var(--type-title-weight); line-height: var(--type-title-line); }
.study-turn-answer { box-sizing: border-box; width: 100%; padding: var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius); background: var(--color-bg); color: var(--color-text); font: inherit; }
.study-turn-answer:focus-visible { outline: var(--focus-width) solid var(--color-focus); outline-offset: var(--focus-offset); }
.study-turn-submit, .study-turn-next { align-self: flex-start; min-height: var(--touch-min); padding: var(--space-1) var(--space-3); border: 1px solid var(--color-accent); border-radius: var(--radius); background: var(--color-accent); color: var(--color-accent-text); font: inherit; cursor: pointer; }
.study-turn-submit:disabled { opacity: 0.6; cursor: progress; }
.study-turn-submit:focus-visible, .study-turn-next:focus-visible { outline: var(--focus-width) solid var(--color-focus); outline-offset: var(--focus-offset); }
.study-turn-status { margin: 0; color: var(--color-text-muted); font-size: var(--type-small-size); }
.study-turn-status.err { color: var(--color-error); }
.study-turn-points { margin: 0; }
.study-turn-label { margin: 0; font-size: var(--type-caption-size); font-weight: var(--type-title-weight); color: var(--color-text-muted); }
.study-turn-points ul { margin: var(--space-1) 0 0; padding-left: var(--space-4); }
.study-turn-verdict { margin: 0; font-weight: var(--type-title-weight); }
.study-turn-follow-up { margin: 0; color: var(--color-text-muted); font-size: var(--type-small-size); }
.study-turn-quote { margin: 0; padding: var(--space-1) var(--space-2); border-left: var(--space-0-5) solid var(--color-border); background: var(--color-surface); color: var(--color-text-muted); font-size: var(--type-small-size); }
`;

const TEXT_EXPLAIN_PLACEHOLDER = "Explain it in your own words";
const TEXT_ANSWER_PLACEHOLDER = "Your answer";
const TEXT_CHECK_EXPLAIN = "Check my explanation";
const TEXT_CHECK_ANSWER = "Check answer";
const TEXT_NEXT = "Next";
const TEXT_PENDING = "Checking...";
const TEXT_COVERED = "Covered";
const TEXT_MISSED = "Missed";
const TEXT_FOLLOW_UP = "Follow-up question";

/** Sends the typed answer and moves the status to sending, then to idle or failed with the shared error text. */
function sendAnswer(
  input: string,
  submit: TurnSubmit,
  setStatus: (status: SubmitStatus) => void,
): void {
  setStatus({ kind: "sending" });
  submit(input).then(
    () => setStatus({ kind: "idle" }),
    (err: unknown) => setStatus({ kind: "failed", message: userMessage(err) }),
  );
}

/** The turn stylesheet, rendered once per view. */
function TurnStyle(): JSX.Element {
  return <style>{STUDY_TURN_CSS}</style>;
}

/** The pending line while the answer is sent, or the shared error text when sending failed. */
function StatusLine({ status }: { status: SubmitStatus }): JSX.Element | null {
  if (status.kind === "sending")
    return <p class="study-turn-status">{TEXT_PENDING}</p>;
  if (status.kind === "failed")
    return <p class="study-turn-status err">{status.message}</p>;
  return null;
}

/** The point quote shown after a graded answer. Callers render it only once the answer is graded. */
function QuoteLine({ quote }: { quote: string }): JSX.Element {
  return <blockquote class="study-turn-quote quote">{quote}</blockquote>;
}

/** A labelled bullet list of points. Renders nothing for an empty list. */
function PointList(props: {
  readonly label: string;
  readonly className: string;
  readonly items: readonly string[];
}): JSX.Element | null {
  if (props.items.length === 0) return null;
  return (
    <div class={`study-turn-points ${props.className}`}>
      <p class="study-turn-label">{props.label}</p>
      <ul>
        {props.items.map((item) => (
          <li>{item}</li>
        ))}
      </ul>
    </div>
  );
}

/** Explain-back turn: a text box for the explanation, the pending state, the covered and missed points, the follow-up. */
export function ExplainBackTurn(props: ExplainBackTurnProps): JSX.Element {
  const [text, setText] = useState("");
  const [status, setStatus] = useState<SubmitStatus>({ kind: "idle" });
  const grade = props.grade;
  return (
    <section class="study-turn explain-back">
      <TurnStyle />
      <textarea
        class="study-turn-answer"
        value={text}
        placeholder={TEXT_EXPLAIN_PLACEHOLDER}
        onInput={(event) => setText(event.currentTarget.value)}
      />
      <button
        type="button"
        class="study-turn-submit"
        disabled={status.kind === "sending"}
        onClick={() => sendAnswer(text, props.submit, setStatus)}
      >
        {TEXT_CHECK_EXPLAIN}
      </button>
      <StatusLine status={status} />
      {grade !== null && (
        <PointList
          label={TEXT_COVERED}
          className="study-turn-covered"
          items={grade.covered}
        />
      )}
      {grade !== null && (
        <PointList
          label={TEXT_MISSED}
          className="study-turn-missed"
          items={grade.missed}
        />
      )}
      {grade?.followUp != null && (
        <p class="study-turn-follow-up">{`${TEXT_FOLLOW_UP}: ${grade.followUp}`}</p>
      )}
      {grade !== null && grade.quote !== "" && <QuoteLine quote={grade.quote} />}
    </section>
  );
}

/** Quiz turn: the question, an answer box, the verdict and the point quote after grading, then Next. */
export function QuizTurn(props: QuizTurnProps): JSX.Element {
  const [answer, setAnswer] = useState("");
  const [status, setStatus] = useState<SubmitStatus>({ kind: "idle" });
  const grade = props.grade;
  return (
    <section class="study-turn quiz-turn">
      <TurnStyle />
      <p class="study-turn-question question">{props.question}</p>
      <input
        class="study-turn-answer"
        type="text"
        value={answer}
        placeholder={TEXT_ANSWER_PLACEHOLDER}
        onInput={(event) => setAnswer(event.currentTarget.value)}
      />
      <button
        type="button"
        class="study-turn-submit"
        disabled={status.kind === "sending"}
        onClick={() => sendAnswer(answer, props.submit, setStatus)}
      >
        {TEXT_CHECK_ANSWER}
      </button>
      <StatusLine status={status} />
      {grade !== null && <p class="study-turn-verdict">{grade.verdict}</p>}
      {grade !== null && <QuoteLine quote={grade.quote} />}
      {grade !== null && (
        <button
          type="button"
          class="study-turn-next"
          onClick={() => props.onNext()}
        >
          {TEXT_NEXT}
        </button>
      )}
    </section>
  );
}
