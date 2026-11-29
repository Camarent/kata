import type { ExamModeResultIn } from "../../coreClientExamMode";
import { button, el } from "../dom";
import { EXAM_MODE_TEXT } from "../strings";

/** One topic to choose from on the exam mode result; `picked` marks the topics the owner picked by hand. */
export interface ExamModeTopic {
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

/**
 * Exam mode result: topics to choose from (picked ones carry the Picked by hand note), Suggestions
 * listing the weak points as suggestions only, score, date, Pass or fail, then Save and Done.
 * Save is disabled until Pass or fail is chosen; it sends the picked topic ids and the form values.
 */
export function renderExamModeResult(props: ExamModeResultProps, handlers: ExamModeResultHandlers): HTMLElement {
  const screen = el("section", undefined, "em-result");
  screen.dataset.notAnalysed = String(props.notAnalysed);
  screen.append(el("h2", EXAM_MODE_TEXT.resultTitle, "em-result-title"));

  screen.append(el("h3", EXAM_MODE_TEXT.resultTopics, "em-result-topics"));
  const topicRows: { id: number; box: HTMLInputElement }[] = [];
  const topicsBox = el("div", undefined, "em-result-topic-list");
  for (const topic of props.topics) {
    const box = el("input");
    box.type = "checkbox";
    box.name = "topic";
    box.value = String(topic.id);
    box.checked = topic.picked;
    topicRows.push({ id: topic.id, box });
    const label = el("label", topic.name);
    label.append(box);
    topicsBox.append(label);
    if (topic.picked) topicsBox.append(el("span", EXAM_MODE_TEXT.resultPicked, "em-result-picked"));
  }
  screen.append(topicsBox);

  if (props.weakPoints.length > 0) {
    screen.append(el("h3", EXAM_MODE_TEXT.resultWeak, "em-result-weak"));
    const weakList = el("ul", undefined, "em-result-weak-list");
    for (const point of props.weakPoints) weakList.append(el("li", point));
    screen.append(weakList);
  }

  const score = el("input");
  score.type = "text";
  score.name = "score";
  score.value = props.score;
  screen.append(el("label", EXAM_MODE_TEXT.resultScore), score);

  const date = el("input");
  date.type = "date";
  date.name = "result_date";
  date.value = props.resultDate;
  screen.append(el("label", EXAM_MODE_TEXT.resultDate), date);

  const passed = el("input");
  passed.type = "radio";
  passed.name = "passed";
  passed.value = "passed";
  passed.checked = props.passed === true;
  const notPassed = el("input");
  notPassed.type = "radio";
  notPassed.name = "passed";
  notPassed.value = "not-passed";
  notPassed.checked = props.passed === false;
  screen.append(
    el("p", EXAM_MODE_TEXT.resultPassfail, "em-result-passfail-label"),
    el("label", EXAM_MODE_TEXT.resultPassed),
    passed,
    el("label", EXAM_MODE_TEXT.resultNotPassed),
    notPassed,
  );

  const collect = (): ExamModeResultIn => ({
    picked_topic_ids: topicRows.filter((row) => row.box.checked).map((row) => row.id),
    score: score.value.trim(),
    result_date: date.value,
    passed: passed.checked,
  });
  const decided = () => {
    save.disabled = !passed.checked && !notPassed.checked;
  };
  const submit = async () => {
    save.disabled = true;
    try {
      await handlers.onSave(collect());
    } catch {
      // The caller reports the failed save; the entered values stay on the screen.
    } finally {
      decided();
    }
  };
  const save = button(EXAM_MODE_TEXT.resultSave, () => void submit(), "em-result-save", props.passed === null);
  passed.addEventListener("change", decided);
  notPassed.addEventListener("change", decided);

  screen.append(save, button(EXAM_MODE_TEXT.resultDone, () => handlers.onDone(), "em-result-done"));
  return screen;
}
