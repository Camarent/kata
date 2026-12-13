/** Which attribute or property marks an option as picked. */
export type PickedKind = "checked" | "aria-checked" | "aria-selected";

/** One reading rule: a container of choices, its options, the question element and the picked kind. */
export interface ExamRule {
  id: string;
  container: string;
  option: string;
  question: string;
  picked: PickedKind;
}

/** Key in extension storage holding the rule list the background wrote at exam start. */
export const EXAM_RULES_KEY = "examModeRules";
/** Most rules kept from one rules file; the rest are dropped. */
export const MAX_RULES = 50;
/** Longest selector a rule may carry. */
export const MAX_SELECTOR_CHARS = 200;

const PICKED_KINDS: readonly PickedKind[] = ["checked", "aria-checked", "aria-selected"];
/** Characters a selector must not carry: markup and statement separators. */
const FORBIDDEN_SELECTOR_CHARS = /[<>;]/;

function isSelector(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_SELECTOR_CHARS && !FORBIDDEN_SELECTOR_CHARS.test(value);
}

function isPickedKind(value: unknown): value is PickedKind {
  return typeof value === "string" && (PICKED_KINDS as readonly string[]).includes(value);
}

/** Read one rule from untrusted JSON; null when any field fails its check. */
function parseRule(raw: unknown): ExamRule | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { id, container, option, question, picked } = raw as Record<string, unknown>;
  if (typeof id !== "string") return null;
  if (!isSelector(container) || !isSelector(option) || !isSelector(question)) return null;
  if (!isPickedKind(picked)) return null;
  return { id, container, option, question, picked };
}

/**
 * Rules from a parsed rules file ({ version, rules }). A rule failing a check is dropped, the list
 * is capped at MAX_RULES, and anything not shaped like a rules file gives an empty list.
 */
export function parseRules(raw: unknown): ExamRule[] {
  if (typeof raw !== "object" || raw === null) return [];
  const list = (raw as Record<string, unknown>).rules;
  if (!Array.isArray(list)) return [];
  const rules: ExamRule[] = [];
  for (const item of list) {
    const rule = parseRule(item);
    if (rule) rules.push(rule);
  }
  return rules.slice(0, MAX_RULES);
}
