// @ts-nocheck
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CLOUD_ONLY_LEVEL,
  COURSE_MODEL_LEVEL,
  DEFAULT_MODEL_LEVEL,
  TASK_CLASSES,
  defaultModelTable,
  modelForClass,
} from "../src/modelLevels";

/** The worker's task class list, read from its source so the two cannot drift. */
const BASE_PY = join(process.cwd(), "../worker/kata_worker/providers/base.py");
const ANCHOR = "TASK_CLASSES = (";

/** Names listed in the worker's TASK_CLASSES tuple, in source order. */
function workerTaskClasses(source: string): string[] {
  const start = source.indexOf(ANCHOR);
  const end = source.indexOf(")", start);
  const body = source.slice(start + ANCHOR.length, end);
  return [...body.matchAll(/"([a-z_]+)"/g)].map((match) => match[1] ?? "");
}

describe("model level table", () => {
  it("lists the same task classes as the worker, in the same order", () => {
    const source = readFileSync(BASE_PY, "utf8");
    expect(source.split(ANCHOR).length - 1).toBe(1);
    expect([...TASK_CLASSES]).toEqual(workerTaskClasses(source));
  });

  it("fails on a copy whose tuple holds an extra name", () => {
    const source = readFileSync(BASE_PY, "utf8").replace(
      ANCHOR,
      `${ANCHOR}"extra", `,
    );
    expect([...TASK_CLASSES]).not.toEqual(workerTaskClasses(source));
  });

  it("maps every class to the default level except generate_course and vision", () => {
    const table = defaultModelTable();
    expect(Object.keys(table).sort()).toEqual([...TASK_CLASSES].sort());
    for (const taskClass of TASK_CLASSES) {
      const expected =
        taskClass === "vision"
          ? CLOUD_ONLY_LEVEL
          : taskClass === "generate_course"
            ? COURSE_MODEL_LEVEL
            : DEFAULT_MODEL_LEVEL;
      expect(table[taskClass]).toBe(expected);
    }
    expect(table.generate_course).toBe("kata-m");
    expect(table.scan_extract).toBe("kata-l");
    expect(table.vision).toBe("cloud");
    expect(DEFAULT_MODEL_LEVEL).toBe("kata-l");
    expect(CLOUD_ONLY_LEVEL).toBe("cloud");
  });

  it("lets a user-edited entry win over the default for generate_course", () => {
    const table = { ...defaultModelTable(), generate_course: "kata-l" };
    expect(modelForClass(table, "generate_course")).toBe("kata-l");
  });

  it("returns the table level for a listed class", () => {
    const table = { ...defaultModelTable(), tag: "kata-xl" };
    expect(modelForClass(table, "tag")).toBe("kata-xl");
    expect(modelForClass(table, "vision")).toBe(CLOUD_ONLY_LEVEL);
  });

  it("reads study_quick and tutor from the table", () => {
    const table = { ...defaultModelTable(), study_quick: "kata-m", tutor: "kata-xl" };
    expect(modelForClass(table, "study_quick")).toBe("kata-m");
    expect(modelForClass(table, "tutor")).toBe("kata-xl");
    expect(defaultModelTable().tutor).toBe(DEFAULT_MODEL_LEVEL);
  });

  it("falls back to the default level for an unknown class, including inherited names", () => {
    const table = defaultModelTable();
    expect(modelForClass(table, "no_such_class")).toBe(DEFAULT_MODEL_LEVEL);
    expect(modelForClass(table, "constructor")).toBe(DEFAULT_MODEL_LEVEL);
  });
});
