import type { JSX } from "preact";
import { mountPreactRoot } from "../jsx/mount";
import { COURSE_VERSION_LABEL, TEXT_COURSE_PAGE } from "../strings";

// TEXT_COURSE_PAGE[1] is Start exam: it is not rendered, since the exam route does not exist yet.
const ITEMS = TEXT_COURSE_PAGE[0];
const BACK = TEXT_COURSE_PAGE[2];
const LOAD_FAILED = TEXT_COURSE_PAGE[3];
const NO_ITEMS = TEXT_COURSE_PAGE[4];

/** Props of the course page: the course title, its version, its items and the Back exit. */
export interface CoursePageProps {
  title: string;
  /** Course version; shown as the version label under the title when set. */
  version?: number;
  items: string[];
  loadFailed: boolean;
  onBack: () => void;
}

/** Course page markup: title, version label, then the items, the no-items text or the could-not-load text. */
function CoursePage(props: CoursePageProps): JSX.Element {
  let body: JSX.Element;
  if (props.loadFailed) {
    body = <p class="error">{LOAD_FAILED}</p>;
  } else if (props.items.length === 0) {
    body = <p class="empty">{NO_ITEMS}</p>;
  } else {
    body = (
      <>
        <h3>{ITEMS}</h3>
        <ul class="course-items">
          {props.items.map((item, index) => (
            <li key={index}>
              <wa-card>{item}</wa-card>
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
 * Course page: the course title, its version label, the list of course items and Back to panel. With no
 * items it shows the no-items text; a failed load shows the could-not-load text in place of the items.
 * The page is a section inside the panel, so it has no main and no h1.
 */
export function renderCoursePage(props: CoursePageProps): HTMLElement {
  return mountPreactRoot(CoursePage,props);
}
