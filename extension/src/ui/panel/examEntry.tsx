import { Fragment, type JSX } from "preact";
// flushSync: a row added by a click is in the DOM when the click returns, as the imperative form was.
import { flushSync } from "preact/compat";
import { useRef, useState } from "preact/hooks";
import { mountPreact } from "../jsx/mount";
import "../jsx/webAwesomeTags";
import { TEXT_EXAM_RESULT_ENTRY } from "../strings";

const [TITLE, DATE, PASSED, NOT_PASSED, SCORE, DOMAINS_LABEL, ADD_DOMAIN, SAVE, CANCEL, FAILED] =
  TEXT_EXAM_RESULT_ENTRY;

/** One domain score row of the exam form. */
interface DomainScoreInput {
  domain: string;
  score: string;
}

/** What the exam form submits: date, result, overall score text and the optional domain scores. */
interface ExamResultInput {
  date: string;
  passed: boolean;
  score: string;
  domains: DomainScoreInput[];
}

/** Props of the exam-result entry screen: whether the last save failed. */
interface ExamEntryProps {
  failed: boolean;
}

/** Actions of the exam-result entry screen. onSave may reject; the screen then shows the save failure. */
export interface ExamEntryHandlers {
  onSave: (result: ExamResultInput) => Promise<void>;
  onCancel: () => void;
}

/** Reads the domain rows: each domain input pairs with the score input at the same index. */
function readDomains(box: HTMLElement | null): DomainScoreInput[] {
  const domains = box?.querySelectorAll<HTMLInputElement>("input[name='domain']") ?? [];
  const scores = box?.querySelectorAll<HTMLInputElement>("input[name='domain-score']") ?? [];
  return [...domains].map((domain, i) => ({
    domain: domain.value.trim(),
    score: (scores[i]?.value ?? "").trim(),
  }));
}

/** The exam form: inputs are read from the DOM at Save, so typed and scripted values both count. */
function ExamEntryForm({ props, handlers }: { props: ExamEntryProps; handlers: ExamEntryHandlers }): JSX.Element {
  const date = useRef<HTMLInputElement>(null);
  const passed = useRef<HTMLInputElement>(null);
  const score = useRef<HTMLInputElement>(null);
  const domainsBox = useRef<HTMLDivElement>(null);
  const sending = useRef(false);
  const [rowCount, setRowCount] = useState(0);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(props.failed);

  // Save sends the form once: a second click while a save is pending does nothing.
  const submit = async (): Promise<void> => {
    if (sending.current) return;
    sending.current = true;
    setSaving(true);
    try {
      await handlers.onSave({
        date: date.current?.value ?? "",
        passed: passed.current?.checked ?? false,
        score: (score.current?.value ?? "").trim(),
        domains: readDomains(domainsBox.current),
      });
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      sending.current = false;
      setSaving(false);
    }
  };

  return (
    <section class="exam-entry">
      <h2>{TITLE}</h2>
      <label>{DATE}</label>
      <input type="date" name="date" ref={date} />
      <div class="em-result-passfail">
        <label>
          <input type="radio" name="passed" value="passed" ref={passed} />
          {PASSED}
        </label>
        <label>
          <input type="radio" name="passed" value="not-passed" />
          {NOT_PASSED}
        </label>
      </div>
      <label>
        {SCORE}
        <input type="text" name="score" ref={score} />
      </label>
      <p class="domains-label">{DOMAINS_LABEL}</p>
      <div class="domains" ref={domainsBox}>
        {Array.from({ length: rowCount }, (_, i) => (
          <Fragment key={i}>
            <label>{DOMAINS_LABEL}</label>
            <input type="text" name="domain" />
            <input type="text" name="domain-score" />
          </Fragment>
        ))}
      </div>
      <wa-button class="btn add-domain" type="button" onClick={() => flushSync(() => setRowCount(rowCount + 1))}>
        {ADD_DOMAIN}
      </wa-button>
      <wa-button class="btn save-result" type="button" disabled={saving} onClick={() => void submit()}>
        {SAVE}
      </wa-button>
      <wa-button class="btn cancel" type="button" onClick={() => handlers.onCancel()}>
        {CANCEL}
      </wa-button>
      <p class="error" role="alert">
        {failed ? FAILED : undefined}
      </p>
    </section>
  );
}

/**
 * Enter exam results: date, Passed or Not passed, overall score, optional domain scores added one
 * row at a time with Add domain score, then Save result and Cancel. Save sends the form once; a
 * rejected save shows "Could not save the result." and keeps the entered values.
 */
export function renderExamEntry(props: ExamEntryProps, handlers: ExamEntryHandlers): HTMLElement {
  return mountPreact(ExamEntryForm, { props, handlers });
}
