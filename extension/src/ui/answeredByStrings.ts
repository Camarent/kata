import type { CloudLevel } from "../cloudSetups";
import type { LevelAnswer, TryReason } from "../answeredBy";

const LEVEL_LABEL: Record<CloudLevel, string> = { quick: "Quick", strong: "Strong" };

/** The phrase that follows a setup name for each try reason, e.g. "Claude had no credit". */
const TRY_PHRASE: Record<TryReason, string> = {
  no_credit: "had no credit",
  key_rejected: "rejected its key",
  offline: "was offline",
  cloud_error: "did not answer",
  no_vision: "cannot read images",
  model_not_found: "did not have the model",
  model_rejected: "rejected the model",
  too_large: "got a request too large",
  permission_missing: "had no permission for its address",
};

/** One line of the Scan tab for a cloud level: the setup that answered, the fallback reason, or the failed tries. */
export function answeredByText(level: CloudLevel, answer: LevelAnswer): string {
  const label = LEVEL_LABEL[level];
  if (answer.kind === "answered") {
    if (answer.because === null) return `${label}: answered by ${answer.setupName} (${answer.model}).`;
    const because = `${answer.because.setupName} ${TRY_PHRASE[answer.because.reason]}`;
    return `${label}: answered by ${answer.setupName} (${answer.model}), because ${because}.`;
  }
  if (answer.tries.length === 0) return `${label}: no answer.`;
  const tries = answer.tries.map((attempt) => `${attempt.setupName} ${TRY_PHRASE[attempt.reason]}`).join(", ");
  return `${label}: no answer. ${tries}.`;
}
