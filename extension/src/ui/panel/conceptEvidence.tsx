// Evidence under a concept row: the newest evidence first, one plain-words line per item, with its date,
// the question and the given answer of a failed answer, and the state change it made. Server text is
// drawn as text nodes only.
import { h, type JSX } from "preact";
import type { ConceptRecord } from "../../coreClientLearningRecord";
import { CONCEPT_EVIDENCE_COPY, REVIEW_TEXT } from "../strings";

type EvidenceItem = ConceptRecord["evidence"][number];

const copy = CONCEPT_EVIDENCE_COPY;
/** State word by the core's state value; a value with no word has no state line. */
const STATE_WORDS: Readonly<Record<string, string>> = {
  new: REVIEW_TEXT.new,
  learning: REVIEW_TEXT.learning,
  known: REVIEW_TEXT.known,
};
const KIND_WORDS: Readonly<Record<string, string>> = copy.kinds;
const OUTCOME_WORDS: Readonly<Record<string, string>> = copy.outcomes;

/** The word for a server value; a prototype key such as `constructor` has none. */
function wordFor(words: Readonly<Record<string, string>>, value: string): string | undefined {
  return Object.hasOwn(words, value) ? words[value] : undefined;
}

/** The plain word of a check kind by the core's kind value; undefined when the kind has no word. */
export function kindWord(kind: string): string | undefined {
  return wordFor(KIND_WORDS, kind);
}

/** The plain-words line of one evidence item; a kind or outcome with no word shows the general line. */
export function evidenceText(item: EvidenceItem): string {
  if (item.kind === "mark") {
    if (item.outcome === "cleared") return copy.markCleared;
    const word = wordFor(STATE_WORDS, item.to_state ?? "");
    return item.outcome === "set" && word !== undefined
      ? copy.markedAs(word)
      : copy.general;
  }
  if (item.kind === "lower_answer") {
    if (item.outcome === "lowered") return copy.lowerLowered;
    if (item.outcome === "kept") return copy.lowerKept;
    return copy.general;
  }
  const kind = kindWord(item.kind);
  const outcome = wordFor(OUTCOME_WORDS, item.outcome);
  if (kind === undefined || outcome === undefined) return copy.general;
  if (item.outcome === "set") {
    return item.kind === "course" ? carriedMarkText(kind, outcome, item.to_state) : copy.general;
  }
  return `${kind}: ${outcome}`;
}

/** A carried trainer mark: the course check that set a state, named by that state. */
function carriedMarkText(kind: string, outcome: string, toState: string | null): string {
  const word = wordFor(STATE_WORDS, toState ?? "");
  return word === undefined ? copy.general : `${kind}: ${outcome} ${word}`;
}

/** The state change line of one item, or null when it changed no state the extension has words for. */
function changedText(item: EvidenceItem): string | null {
  if (item.from_state === null || item.to_state === null) return null;
  if (item.from_state === item.to_state) return null;
  const from = wordFor(STATE_WORDS, item.from_state);
  const to = wordFor(STATE_WORDS, item.to_state);
  if (from === undefined || to === undefined) return null;
  return copy.changed(from, to);
}

/** Newest first by time, then by id for items at the same time. */
function newestFirst(a: EvidenceItem, b: EvidenceItem): number {
  return Date.parse(b.time) - Date.parse(a.time) || b.id - a.id;
}

function evidenceItem(item: EvidenceItem): JSX.Element {
  const changed = changedText(item);
  return h(
    "li",
    { class: "evidence-item" },
    h("time", { class: "evidence-date", dateTime: item.time }, item.time.slice(0, 10)),
    h("span", { class: "evidence-text" }, evidenceText(item)),
    changed === null ? null : h("span", { class: "evidence-change" }, changed),
    item.asked === "" ? null : h("p", { class: "evidence-question" }, `${copy.question}: ${item.asked}`),
    item.answer === "" ? null : h("p", { class: "evidence-answer" }, `${copy.yourAnswer}: ${item.answer}`),
  );
}

export interface ConceptEvidenceProps {
  /** The loaded record, or null while it loads or when it failed. */
  record: ConceptRecord | null;
  /** The failed load's message, or null. */
  error: string | null;
  /** Loads the evidence again. */
  onRetry: () => void;
}

/** The evidence block of one open concept row: its load line, its failed line with Retry, or its list. */
export function ConceptEvidence({ record, error, onRetry }: ConceptEvidenceProps): JSX.Element {
  if (error !== null) {
    return h(
      "div",
      { class: "concept-evidence" },
      h("p", { class: "evidence-status", role: "alert" }, copy.loadFailed),
      h("p", { class: "evidence-error" }, error),
      h("button", { type: "button", class: "evidence-retry", onClick: onRetry }, copy.retry),
    );
  }
  if (record === null) {
    return h("div", { class: "concept-evidence" }, h("p", { class: "evidence-status" }, copy.loading));
  }
  if (record.evidence.length === 0) {
    return h("div", { class: "concept-evidence" }, h("p", { class: "evidence-status" }, copy.empty));
  }
  const items = [...record.evidence].sort(newestFirst);
  return h(
    "div",
    { class: "concept-evidence" },
    h("ul", { class: "evidence-list" }, items.map(evidenceItem)),
  );
}
