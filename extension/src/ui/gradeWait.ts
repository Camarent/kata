/** The states the core reports for one grade ask. */
export type GradeStatus = "pending" | "graded" | "failed";

/**
 * What the wait ended with: graded or failed with the last reading, or still waiting (the read limit
 * came first, or the screen was gone).
 */
export type GradeWait<T extends { readonly status: GradeStatus }> =
  | { readonly kind: "graded"; readonly reading: T }
  | { readonly kind: "failed"; readonly reading: T }
  | { readonly kind: "waiting" };

/** Time between two grade reads, in ms. */
export const GRADE_READ_MS = 1000;
/** Reads a wait makes before it gives up and reports still waiting. */
export const GRADE_READ_LIMIT = 30;

export interface GradeWaitOptions {
  /** Resolves after `ms`; the caller passes the timer, a test passes an instant one. */
  readonly delay: (ms: number) => Promise<void>;
  /** True once the screen that waits is gone; the wait then makes no more reads. */
  readonly isGone: () => boolean;
}

/**
 * Reads a grade through `read` until it is graded or failed. Reads are spaced by GRADE_READ_MS and stop
 * after GRADE_READ_LIMIT reads, or when the screen is gone. A read error rejects with that error.
 */
export async function waitForGrade<T extends { readonly status: GradeStatus }>(
  read: () => Promise<T>,
  options: GradeWaitOptions,
): Promise<GradeWait<T>> {
  for (let attempt = 0; attempt < GRADE_READ_LIMIT; attempt += 1) {
    if (attempt > 0) await options.delay(GRADE_READ_MS);
    if (options.isGone()) return { kind: "waiting" };
    const reading = await read();
    if (reading.status === "graded") return { kind: "graded", reading };
    if (reading.status === "failed") return { kind: "failed", reading };
  }
  return { kind: "waiting" };
}
