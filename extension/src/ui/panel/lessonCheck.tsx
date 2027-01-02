import type { JSX } from "preact";
import { useState } from "preact/hooks";
import type { PathOut } from "../../coreClientPath";
import { PATH_COPY } from "./pathCopy";

type LessonOut = PathOut["lessons"][number];
type CheckQuestion = LessonOut["check"][number];

/** Props of one lesson check: its questions, the concepts the learner already knows, and the answer call. */
export interface LessonCheckProps {
  lessonId: number;
  checks: readonly CheckQuestion[];
  /** Ids of the known concepts of the lesson: a wrong answer on a question of one of them says kata asks first. */
  knownConceptIds: readonly number[];
  /** True while a call runs or the core is down: the radio inputs and Answer are off. */
  off: boolean;
  /** Called with the question index and the chosen choice index, once per question. */
  onAnswer: (question: number, choice: number) => void;
}

/** The text of one answered question: its verdict in words, the chosen answer, and the right answer. */
function answeredLines(check: CheckQuestion): JSX.Element {
  const chosen = check.choice === null ? "" : (check.choices[check.choice] ?? "");
  const right = check.right_index === null ? "" : (check.choices[check.right_index] ?? "");
  return (
    <>
      <p class="lesson-check-verdict">{check.correct === true ? PATH_COPY.lessons.check.right : PATH_COPY.lessons.check.wrong}</p>
      <p>{`${PATH_COPY.lessons.check.yourAnswer}: ${chosen}`}</p>
      <p>{`${PATH_COPY.lessons.check.rightAnswer}: ${right}`}</p>
    </>
  );
}

/**
 * The check of a lesson: one fieldset per question with its choices as radio inputs and an Answer button that
 * is off until one is chosen. An answered question shows Right or Wrong, the chosen and the right answer, and
 * takes no second answer. A wrong answer on a known concept adds the line that kata asks before it changes it.
 */
export function LessonCheck(props: LessonCheckProps): JSX.Element {
  const [picked, setPicked] = useState<Record<number, number | undefined>>({});
  return (
    <div class="lesson-check">
      {props.checks.map((check) => {
        const choice = picked[check.index];
        const inputName = `check-${props.lessonId}-${check.index}`;
        return (
          <fieldset key={check.index}>
            <legend>{check.question}</legend>
            {check.answered ? (
              <>
                {answeredLines(check)}
                {check.correct === false && props.knownConceptIds.includes(check.concept_id) && (
                  <p>{PATH_COPY.lessons.check.askKnown}</p>
                )}
              </>
            ) : (
              <>
                {check.choices.map((text, index) => (
                  <label key={index}>
                    <input
                      type="radio"
                      name={inputName}
                      value={index}
                      checked={choice === index}
                      disabled={props.off}
                      onChange={() => setPicked((prev) => ({ ...prev, [check.index]: index }))}
                    />
                    {text}
                  </label>
                ))}
                <button
                  type="button"
                  class="btn"
                  disabled={props.off || choice === undefined}
                  onClick={() => {
                    if (choice !== undefined) props.onAnswer(check.index, choice);
                  }}
                >
                  {PATH_COPY.lessons.check.answer}
                </button>
              </>
            )}
          </fieldset>
        );
      })}
    </div>
  );
}
