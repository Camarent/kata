import { useRef } from "preact/hooks";
import { Fragment, type JSX } from "preact";
import type { ExamModeResultIn } from "../../coreClientExamMode";
import { mountPreact } from "../jsx/mount";
import { EXAM_MODE_TEXT } from "../strings";

/** One topic to choose from on the exam mode result; `picked` marks the topics the owner picked by hand. */
interface ExamModeTopic {
  id: number;
  name: string;
  picked: boolean;
}

/**
 * Props of the exam mode result screen: every topic (picked ones marked), the weak points shown
 * as suggestions, the score and date text, pass or fail (null when not yet decided), and the count
 * of answers the analysis could not read (data attribute only; no answer key is shown).
 */
export interface ExamModeResultProps {
  topics: ExamModeTopic[];
  weakPoints: string[];
  score: string;
  resultDate: string;
  passed: boolean | null;
  notAnalysed: number;
}

/**
 * Callbacks of the exam mode result screen: Save sends the form once, Done leaves the screen.
 * onSave may reject; the screen then keeps the entered values and enables Save again.
 */
export interface ExamModeResultHandlers {
  onSave(input: ExamModeResultIn): Promise<void>;
  onDone(): void;
}

/** Reads the form values from the screen. The inputs stay uncontrolled, so the entered values survive a rejected save. */
function collect(screen: HTMLElement): ExamModeResultIn {
  return {
    picked_topic_ids: [...screen.querySelectorAll<HTMLInputElement>("input[name=topic]:checked")].map((box) =>
      Number(box.value),
    ),
    score: (screen.querySelector<HTMLInputElement>("input[name=score]")?.value ?? "").trim(),
    result_date: screen.querySelector<HTMLInputElement>("input[name=result_date]")?.value ?? "",
    passed: screen.querySelector<HTMLInputElement>("input[name=passed][value=passed]")?.checked === true,
  };
}

function ExamModeResult({
  topics,
  weakPoints,
  score,
  resultDate,
  passed,
  notAnalysed,
  onSave,
  onDone,
}: ExamModeResultProps & ExamModeResultHandlers): JSX.Element {
  const screen = useRef<HTMLElement>(null);
  const save = useRef<HTMLButtonElement>(null);

  // Save is enabled once either pass or fail radio is checked.
  const verdictChosen = (): boolean => screen.current?.querySelector("input[name=passed]:checked") != null;
  const decided = () => {
    if (save.current) save.current.disabled = !verdictChosen();
  };
  const submit = async () => {
    if (screen.current === null || save.current === null) return;
    save.current.disabled = true;
    try {
      await onSave(collect(screen.current));
    } catch {
      // The caller reports the failed save; the entered values stay on the screen.
    } finally {
      decided();
    }
  };

  return (
    <section class="em-result" ref={screen} data-not-analysed={String(notAnalysed)}>
      <h2 class="em-result-title">{EXAM_MODE_TEXT.resultTitle}</h2>

      <h3 class="em-result-topics">{EXAM_MODE_TEXT.resultTopics}</h3>
      <div class="em-result-topic-list">
        {topics.map((topic) => (
          <Fragment key={topic.id}>
            <label>
              {topic.name}
              <input type="checkbox" name="topic" value={String(topic.id)} checked={topic.picked} />
            </label>
            {topic.picked && <span class="em-result-picked">{EXAM_MODE_TEXT.resultPicked}</span>}
          </Fragment>
        ))}
      </div>

      {weakPoints.length > 0 && (
        <>
          <h3 class="em-result-weak">{EXAM_MODE_TEXT.resultWeak}</h3>
          <ul class="em-result-weak-list">
            {weakPoints.map((point) => (
              <li>{point}</li>
            ))}
          </ul>
        </>
      )}

      <label>
        {EXAM_MODE_TEXT.resultScore}
        <input type="text" name="score" defaultValue={score} />
      </label>

      <label>{EXAM_MODE_TEXT.resultDate}</label>
      <input type="date" name="result_date" defaultValue={resultDate} />

      <p class="em-result-passfail-label">{EXAM_MODE_TEXT.resultPassfail}</p>
      <div class="em-result-passfail">
        <label>
          <input type="radio" name="passed" value="passed" checked={passed === true} onChange={decided} />
          {EXAM_MODE_TEXT.resultPassed}
        </label>
        <label>
          <input type="radio" name="passed" value="not-passed" checked={passed === false} onChange={decided} />
          {EXAM_MODE_TEXT.resultNotPassed}
        </label>
      </div>

      <button ref={save} type="button" class="btn em-result-save" disabled={passed === null} onClick={() => void submit()}>
        {EXAM_MODE_TEXT.resultSave}
      </button>
      <button type="button" class="btn em-result-done" onClick={() => onDone()}>
        {EXAM_MODE_TEXT.resultDone}
      </button>
    </section>
  );
}

/**
 * Exam mode result: topics to choose from (picked ones carry the Picked by hand note), Suggestions
 * listing the weak points as suggestions only, score, date, Pass or fail, then Save and Done.
 * Save is disabled until Pass or fail is chosen; it sends the picked topic ids and the form values.
 */
export function renderExamModeResult(props: ExamModeResultProps, handlers: ExamModeResultHandlers): HTMLElement {
  return mountPreact(ExamModeResult, { ...props, onSave: handlers.onSave, onDone: handlers.onDone });
}
