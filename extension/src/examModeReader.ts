import { parseRules, type ExamRule, type GroupBy, type PickedKind } from "./examModeRules";
import defaultRulesFile from "./examModeRules.default.json";

/** One question read from the page: its text, its choices, and the choice picked (null when none). */
export type ExamQuestion =
  | { kind: "read"; question: string; choices: string[]; picked: string | null }
  | { kind: "unreadable" };

/** Fewest choices a group must have to count as a question. */
const MIN_CHOICES = 2;
/** Longest question or choice text kept, in characters. */
const TEXT_CAP = 4000;
/** Rules bundled with the extension; readExamQuestion reads with these. */
export const DEFAULT_RULES: ExamRule[] = parseRules(defaultRulesFile);

interface Choice {
  text: string;
  picked: boolean;
}

interface Group {
  anchor: Element;
  controls: Element[];
  choices: Choice[];
  questions: Element[];
}

/** Collapse whitespace and trim. */
function clean(text: string | null | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

/** Label text of a native input: aria-label first, then its label element. */
function inputText(input: HTMLInputElement): string {
  const aria = clean(input.getAttribute("aria-label"));
  if (aria) return aria;
  const label = input.labels?.[0];
  return clean(label?.textContent);
}

/** Choice read from an option: a native input by its label and checked state, else its aria-label or text. */
function choiceOf(el: Element, picked: PickedKind): Choice {
  if (el instanceof HTMLInputElement) return { text: inputText(el), picked: el.checked };
  return { text: clean(el.getAttribute("aria-label") ?? el.textContent), picked: el.getAttribute(picked) === "true" };
}

/** Group key of one option under a groupBy rule: its input name, else the nearest fieldset or form. */
function groupKey(el: Element, groupBy: GroupBy, scope: Element): unknown {
  if (el instanceof HTMLInputElement && groupBy === "name" && el.name) return `name:${el.name}`;
  if (el instanceof HTMLInputElement) return el.closest("fieldset, form") ?? scope;
  return null;
}

/** Choice groups from one rule: each container matching the rule, with the options it holds, split by groupBy when set. */
function ruleGroups(doc: Document, rule: ExamRule, claimed: Set<Element>): Group[] {
  const questions = Array.from(doc.querySelectorAll(rule.question));
  const groups: Group[] = [];
  for (const container of Array.from(doc.querySelectorAll(rule.container))) {
    const options = Array.from(container.querySelectorAll(rule.option)).filter((el) => !claimed.has(el));
    options.forEach((el) => claimed.add(el));
    if (!rule.groupBy) {
      // Anchor on the first option, not the container: a question inside the container then comes before the group.
      groups.push({
        anchor: options[0] ?? container,
        controls: options,
        choices: options.map((el) => choiceOf(el, rule.picked)),
        questions,
      });
      continue;
    }
    const byKey = new Map<unknown, Element[]>();
    for (const el of options) {
      const key = groupKey(el, rule.groupBy, container);
      const list = byKey.get(key) ?? [];
      list.push(el);
      byKey.set(key, list);
    }
    for (const controls of byKey.values()) {
      groups.push({ anchor: controls[0], controls, choices: controls.map((el) => choiceOf(el, rule.picked)), questions });
    }
  }
  return groups;
}

/** Choice groups on the page from every rule that parses against it, in document order; each option is claimed by the first rule that reads it. */
function findGroups(doc: Document, rules: ExamRule[]): Group[] {
  const groups: Group[] = [];
  const claimed = new Set<Element>();
  for (const rule of rules) {
    try {
      groups.push(...ruleGroups(doc, rule, claimed));
    } catch {
      // A selector the page engine rejects skips this rule only.
      continue;
    }
  }
  return groups.sort((a, b) => {
    const order = a.anchor.compareDocumentPosition(b.anchor);
    return order & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : order & Node.DOCUMENT_POSITION_PRECEDING ? 1 : 0;
  });
}

/** Nearest question element before the group: not inside it, not a label of one of its controls. */
function questionBefore(group: Group): string | null {
  let found: Element | null = null;
  for (const el of group.questions) {
    const before = el.compareDocumentPosition(group.anchor) & Node.DOCUMENT_POSITION_FOLLOWING;
    if (!before || el.contains(group.anchor)) continue;
    if (el instanceof HTMLLabelElement && el.control && group.controls.includes(el.control)) continue;
    if (group.controls.some((c) => el.contains(c))) continue;
    found = el;
  }
  return found ? clean(found.textContent) : null;
}

/** Reading of one group with at least MIN_CHOICES choices: unreadable without a question or with an empty choice. */
function readingOf(group: Group): ExamQuestion {
  const question = questionBefore(group);
  if (!question) return { kind: "unreadable" };
  if (group.choices.some((c) => c.text === "")) return { kind: "unreadable" };
  const picked = group.choices.find((c) => c.picked)?.text ?? null;
  return {
    kind: "read",
    question: question.slice(0, TEXT_CAP),
    choices: group.choices.map((c) => c.text.slice(0, TEXT_CAP)),
    picked: picked === null ? null : picked.slice(0, TEXT_CAP),
  };
}

/**
 * Read every question on the page, in document order: each choice group with at least two choices
 * found by the rules (container, option, question, picked kind and optional groupBy). A rule whose
 * selector the page rejects is skipped. Pure: it reads the document and never changes it.
 */
export function readExamQuestions(doc: Document, rules: ExamRule[]): ExamQuestion[] {
  return findGroups(doc, rules)
    .filter((g) => g.choices.length >= MIN_CHOICES)
    .map(readingOf);
}

/**
 * Read the first exam question on the page with the bundled default rules: the nearest heading, legend
 * or label before a choice group with at least two choices. Pure: it reads the document and never changes it.
 */
export function readExamQuestion(doc: Document): ExamQuestion {
  return readExamQuestions(doc, DEFAULT_RULES)[0] ?? { kind: "unreadable" };
}
