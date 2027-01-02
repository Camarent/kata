/**
 * Plain-words lines for a refusal of planPath from the track detail's Generate course, by the core's code.
 * A code with no row here shows the generic line of userMessage.
 */
export const PLAN_REFUSAL_COPY: Readonly<Record<string, string>> = {
  no_sources: "This goal has no source to plan from. Add a source to the track first, then generate the course.",
  nothing_to_study: "Every concept of this goal is already known, so there is nothing to study. Add a source with new concepts, then try again.",
  course_limit: "You have reached your course limit. Delete a course to add another.",
  course_name_taken: "A course with this name already exists. Delete it or rename the goal, then try again.",
};

/**
 * Text of the course path screens: the outline (rename, reorder, remove, start) and the lessons screen.
 * The refusals are one text for each refusal code the lessons screen gets from the core.
 */
export const PATH_COPY = {
  heading: "Course outline",
  titleLabel: "Lesson title",
  note: "No lesson is written until you press Start course. A lesson is written when you open it.",
  moveUp: "Move up",
  moveDown: "Move down",
  remove: "Remove",
  save: "Save outline",
  start: "Start course",
  cancel: "Cancel",
  serverDown: "Server down. Saving and starting the course are off.",
  removedNote: "A removed lesson is dropped when you save or start. Cancel restores it.",
  refusals: {
    no_sources: "This course has no sources to write lessons from.",
    outline_not_started: "Start the course before opening its lessons.",
    lesson_not_ready: "This lesson is not ready yet.",
    already_answered: "This check is already answered.",
    lesson_started: "A lesson that is being written, ready or done cannot be removed or given other concepts.",
    concept_not_in_goal: "A concept of this lesson is not in the goal. Take it out of the lesson, then save again.",
  },
  lessons: {
    heading: "Lessons",
    next: "Next lesson",
    openLesson: "Open lesson",
    tryAgain: "Try again",
    readLesson: "Read on the course site",
    notOnSite: "This course is not on the course site yet.",
    publishFailed: "Publishing the course to the course site failed, so it is not on the course site.",
    editOutline: "Edit outline",
    removeCourse: "Remove course",
    removeQuestion: "Remove this course from kata?",
    removeConfirm: "Remove",
    startExam: "Start exam",
    states: {
      planned: "Not written yet",
      generating: "Being written",
      ready: "Ready",
      failed: "Could not be written",
      done: "Done",
    },
    check: {
      answer: "Answer",
      right: "Right",
      wrong: "Wrong",
      yourAnswer: "Your answer",
      rightAnswer: "Right answer",
      askKnown: "You already know this concept. kata asks before it changes the state of a known concept.",
    },
  },
} as const;
