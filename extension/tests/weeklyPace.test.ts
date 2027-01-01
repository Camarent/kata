import { describe, expect, it } from "vitest";
import { type DatedGoal, weeklyPaceMessage } from "../src/weeklyPace";

const DAY_MS = 86_400_000;
const TODAY = Date.UTC(2026, 2, 10, 12); // 2026-03-10 at noon UTC, fixed: no real clock

/** Builds a dated goal; the defaults give a goal with 8 concepts left and no velocity. */
function goal(overrides: Partial<DatedGoal> = {}): DatedGoal {
  return { name: "Algebra", known: 2, total: 10, velocityPerWeek: 0, deadline: "2026-03-20", ...overrides };
}

describe("weeklyPaceMessage: choosing the goal", () => {
  it("returns the concepts per week the goal needs when it is behind", () => {
    // 8 concepts left, 10 days left: ceil(8 * 7 / 10) = ceil(5.6) = 6
    const result = weeklyPaceMessage({ goals: [goal()], lastDismissedAt: null, now: TODAY });
    expect(result).toEqual({ kind: "behind", goal: "Algebra", conceptsPerWeek: 6 });
  });

  it("gives the exact rate when the division is exact", () => {
    // 7 concepts left, 7 days left: exactly 7 per week
    const result = weeklyPaceMessage({
      goals: [goal({ known: 0, total: 7, deadline: "2026-03-17" })],
      lastDismissedAt: null,
      now: TODAY,
    });
    expect(result).toEqual({ kind: "behind", goal: "Algebra", conceptsPerWeek: 7 });
  });

  it("rounds the needed rate up when the division is not exact", () => {
    // 3 concepts left, 10 days left: ceil(3 * 7 / 10) = ceil(2.1) = 3; Math.round would give 2
    const result = weeklyPaceMessage({
      goals: [goal({ known: 7, total: 10, deadline: "2026-03-20" })],
      lastDismissedAt: null,
      now: TODAY,
    });
    expect(result).toEqual({ kind: "behind", goal: "Algebra", conceptsPerWeek: 3 });
  });

  it("picks a behind goal over an earlier dated goal that is on track", () => {
    const onTrackEarlier = goal({ name: "Early", known: 9, total: 10, deadline: "2026-03-12", velocityPerWeek: 4 });
    const behindLater = goal({ name: "Late", deadline: "2026-03-30" });
    const result = weeklyPaceMessage({ goals: [onTrackEarlier, behindLater], lastDismissedAt: null, now: TODAY });
    expect(result).toEqual({ kind: "behind", goal: "Late", conceptsPerWeek: 3 });
  });

  it("picks the earliest date among behind goals", () => {
    const later = goal({ name: "Later", deadline: "2026-04-30" });
    const sooner = goal({ name: "Sooner", deadline: "2026-03-20" });
    const result = weeklyPaceMessage({ goals: [later, sooner], lastDismissedAt: null, now: TODAY });
    expect(result).toEqual({ kind: "behind", goal: "Sooner", conceptsPerWeek: 6 });
  });

  it("is on track when no goal is behind: the earliest date is named", () => {
    // velocity 10 per week covers 8 concepts in 10 days
    const result = weeklyPaceMessage({
      goals: [goal({ name: "Later", deadline: "2026-04-30", velocityPerWeek: 10 }), goal({ velocityPerWeek: 10 })],
      lastDismissedAt: null,
      now: TODAY,
    });
    expect(result).toEqual({ kind: "on_track", goal: "Algebra" });
  });

  it("asks to move the date when the deadline has passed", () => {
    const result = weeklyPaceMessage({
      goals: [goal({ deadline: "2026-03-01" })],
      lastDismissedAt: null,
      now: TODAY,
    });
    expect(result).toEqual({ kind: "move_date", goal: "Algebra" });
  });

  it("gives nothing for a goal with total 0", () => {
    const result = weeklyPaceMessage({ goals: [goal({ known: 0, total: 0 })], lastDismissedAt: null, now: TODAY });
    expect(result).toBeNull();
  });

  it("gives nothing when every concept is known", () => {
    const result = weeklyPaceMessage({ goals: [goal({ known: 10, total: 10 })], lastDismissedAt: null, now: TODAY });
    expect(result).toBeNull();
  });

  it("gives nothing when there are no goals", () => {
    expect(weeklyPaceMessage({ goals: [], lastDismissedAt: null, now: TODAY })).toBeNull();
  });
});

describe("weeklyPaceMessage: dismissal", () => {
  it("gives nothing 6 days 23 hours after a dismissal", () => {
    const dismissedAt = TODAY - (6 * DAY_MS + 23 * 3_600_000);
    const result = weeklyPaceMessage({ goals: [goal()], lastDismissedAt: dismissedAt, now: TODAY });
    expect(result).toBeNull();
  });

  it("gives the message again 7 days after a dismissal", () => {
    const dismissedAt = TODAY - 7 * DAY_MS;
    const result = weeklyPaceMessage({ goals: [goal()], lastDismissedAt: dismissedAt, now: TODAY });
    expect(result).toEqual({ kind: "behind", goal: "Algebra", conceptsPerWeek: 6 });
  });
});
