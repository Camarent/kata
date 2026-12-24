/**
 * Calibration view of the assistant card: starts a calibration run on the page concept, shows one probe
 * at a time, sends the learner's yes or no and shows the finish summary (the concepts set known).
 * The core decides when the run stops: a reply with `done` ends it. The client is passed in as a small
 * interface; the study client functions of coreClientStudy are bound by the caller.
 */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { Btn } from "../jsx/Btn";
import { userMessage } from "../userMessage";
import type {
  StudyCalibrationAnswerIn,
  StudyCalibrationOut,
  StudyCalibrationStartIn,
} from "../../coreClientStudy";
import type { StudyConceptId } from "../../studyConcept";

/** A study call's input with its concept id typed as a matched study concept: a page concept id does not fit. */
export type StudyConceptInput<TIn extends { concept_id: number }> = Omit<
  TIn,
  "concept_id"
> & {
  readonly concept_id: StudyConceptId;
};

const START = "Start calibration";
const KNOW = "Yes, I know it";
const DONT_KNOW = "No";
const TEXT_PENDING = "Checking...";
const TEXT_PROBE = "Do you already know this concept?";
const TEXT_FINISHED = "Calibration finished.";

/** The client calls the view makes, named after the client functions; the caller binds the client. */
export interface CalibrationApi {
  startStudyCalibration(
    input: StudyConceptInput<StudyCalibrationStartIn>,
  ): Promise<StudyCalibrationOut>;
  answerStudyCalibration(
    runId: number,
    input: StudyCalibrationAnswerIn,
  ): Promise<StudyCalibrationOut>;
}

/** Where the run stands: `idle` before the start, `probing` on one probe, `finished` with the concepts set known. */
type CalibrationView =
  | { readonly kind: "idle" }
  | {
      readonly kind: "probing";
      readonly runId: number;
      readonly probe: number | null;
      readonly asked: number;
    }
  | { readonly kind: "finished"; readonly written: readonly number[] };

interface CardCalibrateProps {
  readonly api: CalibrationApi;
  /** The study concept of the page the run calibrates from. */
  readonly conceptId: StudyConceptId;
}

/** Maps one core reply to the view: a reply with `done` finishes the run, any other shows its probe. */
function viewOf(out: StudyCalibrationOut): CalibrationView {
  if (out.done) return { kind: "finished", written: out.written ?? [] };
  return {
    kind: "probing",
    runId: out.run_id,
    probe: out.probe,
    asked: out.asked,
  };
}

/** The calibration view as a Preact component. */
export function CardCalibrate({
  api,
  conceptId,
}: CardCalibrateProps): JSX.Element {
  const [view, setView] = useState<CalibrationView>({ kind: "idle" });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Runs one core call; the view moves on when it answers, the shared error text shows when it fails. */
  async function call(request: Promise<StudyCalibrationOut>): Promise<void> {
    setPending(true);
    setError(null);
    try {
      setView(viewOf(await request));
    } catch (err: unknown) {
      setError(userMessage(err));
    } finally {
      setPending(false);
    }
  }

  function start(): void {
    void call(api.startStudyCalibration({ concept_id: conceptId }));
  }

  function answer(correct: boolean): void {
    if (view.kind !== "probing") return;
    void call(api.answerStudyCalibration(view.runId, { correct }));
  }

  let body: JSX.Element;
  if (view.kind === "idle") {
    body = (
      <Btn
        label={START}
        onClick={start}
        disabled={pending}
        cls="calibrate-start"
      />
    );
  } else if (view.kind === "probing") {
    body = (
      <div class="calibrate-probe">
        <p class="calibrate-asked">{`Question ${view.asked + 1}`}</p>
        <p class="calibrate-question">{TEXT_PROBE}</p>
        {view.probe !== null && (
          <p class="calibrate-concept">{`Concept ${view.probe}`}</p>
        )}
        <Btn
          label={KNOW}
          onClick={() => answer(true)}
          disabled={pending}
          cls="calibrate-yes"
        />
        <Btn
          label={DONT_KNOW}
          onClick={() => answer(false)}
          disabled={pending}
          cls="calibrate-no"
        />
      </div>
    );
  } else {
    body = (
      <p class="calibrate-finish">
        {`${TEXT_FINISHED} Concepts set known: ${view.written.length}.`}
      </p>
    );
  }

  return (
    <section class="card-calibrate">
      {body}
      {pending && <p class="calibrate-status">{TEXT_PENDING}</p>}
      {error !== null && <p class="calibrate-error err">{error}</p>}
    </section>
  );
}
