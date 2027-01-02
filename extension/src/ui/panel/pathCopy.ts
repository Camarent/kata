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
  refusals: {
    no_sources: "This course has no sources to write lessons from.",
    outline_not_started: "Start the course before opening its lessons.",
    lesson_not_ready: "This lesson is not ready yet.",
    already_answered: "This check is already answered.",
  },
} as const;
