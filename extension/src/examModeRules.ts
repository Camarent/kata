/** Which attribute or property marks an option as picked. */
export type PickedKind = "checked" | "aria-checked" | "aria-selected";

/** How the options of one rule split into choice groups: by input name, or by nearest fieldset or form. */
export type GroupBy = "name" | "scope";

/** One reading rule: a container of choices, its options, the question element, the picked kind and the optional groupBy. */
export interface ExamRule {
  id: string;
  container: string;
  option: string;
  question: string;
  picked: PickedKind;
  groupBy?: GroupBy;
}

/** Key in extension storage holding the rule list the background wrote at exam start. */
export const EXAM_RULES_KEY = "examModeRules";
/** Most rules kept from one rules file; the rest are dropped. */
export const MAX_RULES = 50;
/** Longest selector a rule may carry. */
export const MAX_SELECTOR_CHARS = 200;

const PICKED_KINDS: readonly PickedKind[] = ["checked", "aria-checked", "aria-selected"];
const GROUP_BY_KINDS: readonly GroupBy[] = ["name", "scope"];
/** Characters a selector must not carry: markup and statement separators. */
const FORBIDDEN_SELECTOR_CHARS = /[<>;]/;

function isSelector(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_SELECTOR_CHARS && !FORBIDDEN_SELECTOR_CHARS.test(value);
}

function isPickedKind(value: unknown): value is PickedKind {
  return typeof value === "string" && (PICKED_KINDS as readonly string[]).includes(value);
}

function isGroupBy(value: unknown): value is GroupBy {
  return typeof value === "string" && (GROUP_BY_KINDS as readonly string[]).includes(value);
}

/** Read one rule from untrusted JSON; null when any field fails its check. */
function parseRule(raw: unknown): ExamRule | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { id, container, option, question, picked, groupBy } = raw as Record<string, unknown>;
  if (typeof id !== "string") return null;
  if (!isSelector(container) || !isSelector(option) || !isSelector(question)) return null;
  if (!isPickedKind(picked)) return null;
  // The core serializes an absent groupBy as null; both null and undefined mean no grouping.
  if (groupBy !== undefined && groupBy !== null && !isGroupBy(groupBy)) return null;
  const rule: ExamRule = { id, container, option, question, picked };
  if (isGroupBy(groupBy)) rule.groupBy = groupBy;
  return rule;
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
