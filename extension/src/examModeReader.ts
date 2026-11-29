/** One question read from the page: its text, its choices, and the choice picked (null when none). */
export type ExamQuestion =
  | { kind: "read"; question: string; choices: string[]; picked: string | null }
  | { kind: "unreadable" };

/** Fewest choices a group must have to count as a question. */
const MIN_CHOICES = 2;
/** Elements that can carry the question text before a group of choices. */
const QUESTION_SELECTOR = "legend, label, h1, h2, h3, h4, h5, h6, [role='heading']";
/** Native inputs that form a choice group. */
const CHOICE_INPUT_SELECTOR = "input[type='radio'], input[type='checkbox']";
/** Container roles whose options form a choice group. */
const CHOICE_ROLE_SELECTOR = "[role='radiogroup'], [role='listbox']";
/** Option elements read inside a role container when it holds no native input. */
const OPTION_SELECTOR = "[role='option'], [role='radio'], [role='checkbox']";

interface Choice {
  text: string;
  picked: boolean;
}

interface Group {
  anchor: Element;
  controls: Element[];
  choices: Choice[];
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

/** Choice read from a native input. */
function inputChoice(input: HTMLInputElement): Choice {
  return { text: inputText(input), picked: input.checked };
}

/** Choice read from a role option: its aria-label or text, picked by aria-checked or aria-selected. */
function optionChoice(el: Element): Choice {
  const picked = el.getAttribute("aria-checked") === "true" || el.getAttribute("aria-selected") === "true";
  return { text: clean(el.getAttribute("aria-label") ?? el.textContent), picked };
}

/** Choice groups on the page: role containers, then native radios by name and checkboxes by parent. */
function findGroups(doc: Document): Group[] {
  const groups: Group[] = [];
  const roleRoots = Array.from(doc.querySelectorAll<HTMLElement>(CHOICE_ROLE_SELECTOR));
  for (const root of roleRoots) {
    const inputs = Array.from(root.querySelectorAll<HTMLInputElement>(CHOICE_INPUT_SELECTOR));
    const choices = inputs.length > 0
      ? inputs.map(inputChoice)
      : Array.from(root.querySelectorAll(OPTION_SELECTOR)).map(optionChoice);
    const controls = inputs.length > 0 ? inputs : Array.from(root.querySelectorAll(OPTION_SELECTOR));
    groups.push({ anchor: root, controls, choices });
  }
  const byKey = new Map<unknown, HTMLInputElement[]>();
  for (const input of Array.from(doc.querySelectorAll<HTMLInputElement>(CHOICE_INPUT_SELECTOR))) {
    if (input.closest(CHOICE_ROLE_SELECTOR)) continue;
    const key = input.type === "radio" && input.name
      ? `radio:${input.name}`
      : input.closest("fieldset, form") ?? doc;
    const list = byKey.get(key) ?? [];
    list.push(input);
    byKey.set(key, list);
  }
  for (const inputs of byKey.values()) {
    groups.push({ anchor: inputs[0], controls: inputs, choices: inputs.map(inputChoice) });
  }
  return groups.sort((a, b) => {
    const order = a.anchor.compareDocumentPosition(b.anchor);
    return order & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : order & Node.DOCUMENT_POSITION_PRECEDING ? 1 : 0;
  });
}

/** Nearest question element before the group: not inside it, not a label of one of its controls. */
function questionBefore(doc: Document, group: Group): string | null {
  let found: Element | null = null;
  for (const el of Array.from(doc.querySelectorAll(QUESTION_SELECTOR))) {
    const before = el.compareDocumentPosition(group.anchor) & Node.DOCUMENT_POSITION_FOLLOWING;
    if (!before || el.contains(group.anchor)) continue;
    if (el instanceof HTMLLabelElement && el.control && group.controls.includes(el.control)) continue;
    if (group.controls.some((c) => el.contains(c))) continue;
    found = el;
  }
  return found ? clean(found.textContent) : null;
}

/**
 * Read the first exam question on the page: the nearest heading, legend or label before a group of
 * radio or checkbox inputs (or role radiogroup or listbox options) with at least two choices.
 * Pure: it reads the document and never changes it.
 */
export function readExamQuestion(doc: Document): ExamQuestion {
  const group = findGroups(doc).find((g) => g.choices.length >= MIN_CHOICES);
  if (!group) return { kind: "unreadable" };
  const question = questionBefore(doc, group);
  if (!question) return { kind: "unreadable" };
  if (group.choices.some((c) => c.text === "")) return { kind: "unreadable" };
  const picked = group.choices.find((c) => c.picked)?.text ?? null;
  return { kind: "read", question, choices: group.choices.map((c) => c.text), picked };
}
