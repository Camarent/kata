import type { JSX } from "preact";
import type { CourseConcept } from "../../coreClientCourses";
import { mountPreactRoot } from "../jsx/mount";
import { COURSE_VERSION_LABEL, REVIEW_TEXT, TEXT_COURSE_PAGE } from "../strings";

// TEXT_COURSE_PAGE[1] is Start exam: it is not rendered, since the exam route does not exist yet.
const CONCEPTS = TEXT_COURSE_PAGE[0];
const BACK = TEXT_COURSE_PAGE[2];
const LOAD_FAILED = TEXT_COURSE_PAGE[3];
const NO_CONCEPTS = TEXT_COURSE_PAGE[5];
const PROGRESS = TEXT_COURSE_PAGE[6];
// The chip words are the review rows' words; a missing concept has no chip text (the core drops it from the list).
const CHIP_TEXT: Record<CourseConcept["state"], string> = { ...REVIEW_TEXT, missing: "" };

/** Props of the course page: the course title, its version, its concepts and the Back exit. */
interface CoursePageProps {
  title: string;
  /** Course version; shown as the version label under the title when set. */
  version?: number;
  /** Unset while the concepts load; an empty list means the course has no concepts. */
  concepts?: CourseConcept[];
  loadFailed: boolean;
  onBack: () => void;
}

/** The progress line: known of total, with both numbers from the concepts. */
function progressText(known: number, total: number): string {
  return PROGRESS.replace("{known}", String(known)).replace("{total}", String(total));
}

/** Course page markup: title, version label, then the concept rows with progress, the no-concepts text or the could-not-load text. */
function CoursePage(props: CoursePageProps): JSX.Element {
  const concepts = props.concepts ?? [];
  const known = concepts.filter((concept) => concept.state === "known").length;
  let body: JSX.Element | null = null;
  if (props.loadFailed) {
    body = <p class="error">{LOAD_FAILED}</p>;
  } else if (props.concepts === undefined) {
    // Still loading: no rows and no empty line until the answer comes.
    body = null;
  } else if (concepts.length === 0) {
    body = <p class="empty">{NO_CONCEPTS}</p>;
  } else {
    body = (
      <>
        <h3>{CONCEPTS}</h3>
        <p class="course-progress">{progressText(known, concepts.length)}</p>
        <progress class="course-bar" value={known} max={concepts.length} />
        <ul class="course-items">
          {concepts.map((concept) => (
            <li key={concept.id} class="course-concept">
              <span class="label">{concept.label}</span>
              <wa-badge class={`sg ${concept.state}`}>{CHIP_TEXT[concept.state]}</wa-badge>
            </li>
          ))}
        </ul>
      </>
    );
  }
  return (
    <section class="course-page">
      <h2>{props.title}</h2>
      {props.version !== undefined && <p class="course-version">{`${COURSE_VERSION_LABEL} ${props.version}`}</p>}
      {body}
      <button type="button" class="btn" onClick={() => props.onBack()}>
        {BACK}
      </button>
    </section>
  );
}

/**
 * Course page: the course title, its version label, the concept rows (label and state chip) with the
 * known-of-total progress, and Back to panel. With no concepts it shows the no-concepts text; a failed
 * load shows the could-not-load text in place of the rows. The page is a section inside the panel, so it
 * has no main and no h1.
 */
export function renderCoursePage(props: CoursePageProps): HTMLElement {
  return mountPreactRoot(CoursePage, props);
}
