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
  "quiz_generate",
  "vision",
  "exam_analyse",
] as const;

/** Model level a task class uses when the table has no entry for it. */
export const DEFAULT_MODEL_LEVEL = "kata-l";

/** Model level that only the cloud engine can serve; vision defaults to it. */
export const CLOUD_ONLY_LEVEL = "cloud";

/** Task class to model level. */
export type ModelTable = Record<string, string>;

/** The default table: every task class uses DEFAULT_MODEL_LEVEL except vision, which uses CLOUD_ONLY_LEVEL. */
export function defaultModelTable(): ModelTable {
  const table: ModelTable = {};
  for (const taskClass of TASK_CLASSES) {
    table[taskClass] = taskClass === "vision" ? CLOUD_ONLY_LEVEL : DEFAULT_MODEL_LEVEL;
  }
  return table;
}

/** The model level for taskClass; a class the table does not hold uses DEFAULT_MODEL_LEVEL. */
export function modelForClass(table: Readonly<ModelTable>, taskClass: string): string {
  return Object.prototype.hasOwnProperty.call(table, taskClass)
    ? (table[taskClass] ?? DEFAULT_MODEL_LEVEL)
    : DEFAULT_MODEL_LEVEL;
}
