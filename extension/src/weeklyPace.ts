const DAY_MS = 86_400_000;
const DAYS_PER_WEEK = 7;
/** After a dismissal the weekly pace message stays away for this long. */
const DISMISS_MS = 7 * DAY_MS;

/** A track goal with a date. `deadline` is a calendar date, `YYYY-MM-DD`, read as UTC midnight. */
export interface DatedGoal {
  readonly name: string;
  readonly known: number;
  readonly total: number;
  /** Concepts the learner has been covering per week, the pace the goal is checked against. */
  readonly velocityPerWeek: number;
  readonly deadline: string;
}

/** The one correction the weekly check shows. `conceptsPerWeek` is set only for a goal that is behind. */
export type PaceMessage =
  | { readonly kind: "behind"; readonly goal: string; readonly conceptsPerWeek: number }
  | { readonly kind: "move_date"; readonly goal: string }
  | { readonly kind: "on_track"; readonly goal: string };

interface GoalPace {
  readonly goal: DatedGoal;
  readonly daysLeft: number;
  readonly behind: boolean;
  readonly conceptsPerWeek: number;
}

/** Whole UTC days from `now` to `deadline`; the deadline day itself counts as 0. */
function daysUntil(deadline: string, now: number): number {
  const deadlineMs = Date.parse(`${deadline}T00:00:00Z`);
  const todayMs = Math.floor(now / DAY_MS) * DAY_MS;
  return Math.round((deadlineMs - todayMs) / DAY_MS);
}

function assessPace(goal: DatedGoal, now: number): GoalPace {
  const remaining = goal.total - goal.known;
  const daysLeft = daysUntil(goal.deadline, now);
  const behind = daysLeft <= 0 || remaining * DAYS_PER_WEEK > goal.velocityPerWeek * daysLeft;
  const conceptsPerWeek = daysLeft > 0 ? Math.ceil((remaining * DAYS_PER_WEEK) / daysLeft) : 0;
  return { goal, daysLeft, behind, conceptsPerWeek };
}

/**
 * Picks one open goal and returns its weekly correction. Behind goals come first, then the earliest date.
 * Returns null while dismissed (less than 7 days since `lastDismissedAt`), or when no goal has concepts left.
 */
export function weeklyPaceMessage(input: {
  readonly goals: readonly DatedGoal[];
  readonly lastDismissedAt: number | null;
  readonly now: number;
}): PaceMessage | null {
  const { goals, lastDismissedAt, now } = input;
  if (lastDismissedAt !== null && now - lastDismissedAt < DISMISS_MS) return null;
  const open = goals.filter((goal) => goal.total > 0 && goal.known < goal.total).map((goal) => assessPace(goal, now));
  if (open.length === 0) return null;
  const behind = open.filter((pace) => pace.behind);
  const pool = behind.length > 0 ? behind : open;
  const chosen = pool.reduce((earliest, pace) => (pace.daysLeft < earliest.daysLeft ? pace : earliest));
  if (chosen.daysLeft <= 0) return { kind: "move_date", goal: chosen.goal.name };
  if (chosen.behind) return { kind: "behind", goal: chosen.goal.name, conceptsPerWeek: chosen.conceptsPerWeek };
  return { kind: "on_track", goal: chosen.goal.name };
}
