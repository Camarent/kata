/**
 * The per-task model table: each task class maps to a model level. The class names mirror
 * TASK_CLASSES in worker/kata_worker/providers/base.py; a test keeps the two lists equal.
 */

/** Task classes the add-on routes to a model, in the worker's order. */
export const TASK_CLASSES = [
  "tag",
  "explain",
  "summary",
  "batch",
  "generate_course",
  "extract_syllabus",
  "scan_classify",
  "scan_extract",
  "scan_match",
  "quiz_generate",
  "vision",
  "exam_analyse",
  "study_quick",
  "tutor",
] as const;

/** Model level a task class uses when the table has no entry for it. */
export const DEFAULT_MODEL_LEVEL = "kata-l";

/** Model level the course generator uses. */
export const COURSE_MODEL_LEVEL = "kata-m";

/** Model level that only the cloud engine can serve; vision defaults to it. */
export const CLOUD_ONLY_LEVEL = "cloud";

/** Task class to model level. */
export type ModelTable = Record<string, string>;

/** The default table: generate_course uses COURSE_MODEL_LEVEL, vision uses CLOUD_ONLY_LEVEL, every other class uses DEFAULT_MODEL_LEVEL. */
export function defaultModelTable(): ModelTable {
  const table: ModelTable = {};
  for (const taskClass of TASK_CLASSES) {
    if (taskClass === "vision") {
      table[taskClass] = CLOUD_ONLY_LEVEL;
    } else if (taskClass === "generate_course") {
      table[taskClass] = COURSE_MODEL_LEVEL;
    } else {
      table[taskClass] = DEFAULT_MODEL_LEVEL;
    }
  }
  return table;
}

/** The model level for taskClass; a class the table does not hold uses DEFAULT_MODEL_LEVEL. */
export function modelForClass(
  table: Readonly<ModelTable>,
  taskClass: string,
): string {
  return Object.prototype.hasOwnProperty.call(table, taskClass)
    ? (table[taskClass] ?? DEFAULT_MODEL_LEVEL)
    : DEFAULT_MODEL_LEVEL;
}
