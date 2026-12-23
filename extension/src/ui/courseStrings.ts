/** Copy of the course preview actions (Open course page, Start exam) when the action cannot run. */
export const COURSE_ACTION_TEXT = {
  /** Shown when the core has no open link for the course yet: the course page is not ready, so no page or exam opens. */
  notReady: "The course page is not ready yet, so the exam cannot start.",
} as const;
