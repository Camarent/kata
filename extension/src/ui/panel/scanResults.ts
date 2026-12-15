import { h, type JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { PanelHandlers } from "../../types";
import { mountPreact } from "../jsx/mount";
import { renderStateMenu } from "../stateMenu";
import {
  HL_HOVER_MENU_TEXT,
  INLINE_PENDING_COPY,
  TEXT_SCAN_RESULTS,
  TEXT_SUMMARY_PANEL,
} from "../strings";
import { groupBySubject, type SubjectGroup } from "./subjectGroups";
import { SummaryTopics, type SummaryTopicView } from "./summaryPanel";

/** Heading of the Knowledge summary segment inside the scan-results frame (the summary panel's title). */
const SUMMARY_TITLE = TEXT_SUMMARY_PANEL[0];

/** Sort control of the ready list: the label, the sort key and the two directions (inventory strings). */
const SORT_BY = TEXT_SCAN_RESULTS[2];
const SORT_KEY = TEXT_SCAN_RESULTS[3];
const SORT_UP = TEXT_SCAN_RESULTS[7];
const SORT_DOWN = TEXT_SCAN_RESULTS[8];

/** Sort direction of the ready list; `page` keeps the scan's own order. */
type SortOrder = "page" | "up" | "down";

/** Rows by label, A to Z or Z to A. `page` returns the rows as given. Sorts a copy; the input is not changed. */
function sortRows(rows: ScanResultRow[], order: SortOrder): ScanResultRow[] {
  if (order === "page") return rows;
  const sorted = [...rows].sort((a, b) => a.label.localeCompare(b.label));
  return order === "down" ? sorted.reverse() : sorted;
}

const [
  ,
  SCAN_PAGE,
  ,
  ,
  ,
  ,
  ,
  ,
  ,
  ,
  ,
  ,
  ,
  ,
  ,
  KNOWN,
  LEARNING,
  NEW,
  ,
  ,
  ,
  ,
  ,
  ,
  ,
  ,
  ,
  EMPTY,
  ,
  ERROR,
  OFFLINE,
  ,
  FAILED,
] = TEXT_SCAN_RESULTS;

/** Concept state shown as a badge on a scan-result row. */
type ScanResultState = "new" | "learning" | "known";

/**
 * One concept row: its label, the subject it is grouped under, and its state. Long labels clamp to
 * two lines. A row with a topicId and a state other than known shows the "I know this" button.
 */
export interface ScanResultRow {
  label: string;
  subject: string;
  state: ScanResultState;
  topicId?: number;
  /** Concept of the row (the block's first matched concept); the state icons set it. */
  conceptId?: number;
  /** Page block id of the row; the "I know this" mark is keyed by it so it survives a re-scan. */
  blockId?: string;
  /** Earlier merges into the row's concept; each shows as an alias with Undo. Unset or empty: no line. */
  alsoKnownAs?: { mergeId: number; label: string }[];
}

const LONG_LABEL_WORDS = 6;
/** Clause boundaries a display label is cut at: punctuation, dashes, or a linking word. */
const CLAUSE_BOUNDARY = /[,;:()—–]| (?:is|are|which|that) /;

/**
 * The label to show. A label over six words or ending in a period shows its first noun phrase, cut
 * at a clause boundary. Display only: the stored label is not changed.
 */
function displayLabel(label: string): string {
  const trimmed = label.trim();
  if (trimmed.split(/\s+/).length <= LONG_LABEL_WORDS && !trimmed.endsWith(".")) return label;
  const phrase = (trimmed.split(CLAUSE_BOUNDARY)[0] ?? trimmed).trim().replace(/\.$/, "").trim();
  return phrase.length > 0 ? phrase : label;
}

/** Screen state: empty (no scan yet), loading, error, offline, or ready with rows. */
export type ScanResultsStatus = "empty" | "loading" | "error" | "offline" | "ready";

/**
 * Props of the scan-results screen. `message` is the banner copy for the error and offline states
 * (mapped from the failure by the caller); unset shows the scan's own failure copy. `failedCount`
 * is the number of blocks that failed to scan; unset or 0 shows no failure line. `topics` set
 * shows the Knowledge summary segment (topic list) inside the same frame; unset shows none.
 * `scanDisabledHint` set disables the Scan page button and shows the hint beside it; unset leaves it enabled.
 */
interface ScanResultsProps {
  status: ScanResultsStatus;
  rows: ScanResultRow[];
  message?: string;
  failedCount?: number;
  topics?: SummaryTopicView[];
  scanDisabledHint?: string;
}

const BADGE: Record<ScanResultState, string> = { new: NEW, learning: LEARNING, known: KNOWN };

/**
 * One ready row: label, state badge (wa-badge) and, for a tagged row not yet known, the "I know
 * this" wa-button. A success turns the badge to known and removes the button in place.
 */
function ScanRow({
  row,
  handlers,
}: {
  row: ScanResultRow;
  handlers: PanelHandlers;
}): JSX.Element {
  const [known, setKnown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [chosen, setChosen] = useState<ScanResultState | null>(null);
  const [undone, setUndone] = useState<number[]>([]);
  // A local pick belongs to the state the row had when it was made: a re-scan that changes the state drops it.
  const seenState = useRef(row.state);
  useEffect(() => {
    if (seenState.current === row.state) return;
    seenState.current = row.state;
    setKnown(false);
    setChosen(null);
    setNote("");
  }, [row.state]);
  const state: ScanResultState = chosen ?? (known ? "known" : row.state);
  const badge = h("wa-badge", { class: `badge sg ${state}` }, BADGE[state]);
  const label = h("span", { class: "nm clamp2" }, displayLabel(row.label));
  const topicId = row.topicId;
  const conceptId = row.conceptId;
  const chooseState = async (next: ScanResultState): Promise<void> => {
    if (conceptId === undefined) return;
    await handlers.onSetConcept(conceptId, next);
    setChosen(next);
  };
  // The state icons: rebuilt when the state or the concept changes, so aria-pressed follows the state
  // and a press always writes to the concept the row shows now (the closure holds that concept id).
  const attachStateMenu = (host: HTMLElement | null): void => {
    const concept = String(conceptId);
    if (
      host === null ||
      (host.dataset.state === state && host.dataset.concept === concept)
    )
      return;
    host.dataset.state = state;
    host.dataset.concept = concept;
    host.replaceChildren(renderStateMenu(state, chooseState, "wa-button"));
  };
  const icons =
    conceptId === undefined
      ? null
      : h("span", { class: "state-icons", ref: attachStateMenu });
  // A known row with no local pick has no button; a New or Learning press on it brings the button back.
  // (The button itself is hidden whenever the computed state is known.)
  // The alias line takes its own row after the controls; Undo drops that merge from the line in place.
  const undoMerge = async (mergeId: number): Promise<void> => {
    await handlers.onUndoConceptMerge?.(mergeId);
    setUndone((done) => [...done, mergeId]);
  };
  const merges = (row.alsoKnownAs ?? []).filter((merge) => !undone.includes(merge.mergeId));
  const aliasLine =
    merges.length === 0
      ? null
      : h(
          "span",
          { class: "also-known" },
          HL_HOVER_MENU_TEXT.alsoKnownAs,
          merges.map((merge) =>
            h(
              "span",
              { key: merge.mergeId, class: "alias" },
              " ",
              merge.label,
              " ",
              h(
                "wa-button",
                {
                  class: "btn",
                  type: "button",
                  onClick: () => void undoMerge(merge.mergeId),
                },
                HL_HOVER_MENU_TEXT.undoMerge,
              ),
            ),
          ),
        );
  const rowClass = aliasLine === null ? "rrow" : "rrow has-aliases";
  if (topicId === undefined || (row.state === "known" && chosen === null))
    return h("li", { class: rowClass }, label, badge, icons, aliasLine);
  const markKnown = async (): Promise<void> => {
    setBusy(true);
    try {
      const outcome = await handlers.onKnown(topicId, row.blockId);
      setKnown(true);
      setNote(
        outcome === "saved"
          ? INLINE_PENDING_COPY.knownSaved
          : INLINE_PENDING_COPY.knownQueuedOffline,
      );
    } catch {
      setNote(INLINE_PENDING_COPY.knownFailed);
      setBusy(false);
    }
  };
  // Success turns the badge to known and removes the button in place; the note stays.
  // Hidden once the computed state is known, so a Known icon press also removes it.
  const button =
    state === "known"
      ? null
      : h(
          "wa-button",
          {
            class: "btn",
            type: "button",
            disabled: busy,
            onClick: () => void markKnown(),
          },
          INLINE_PENDING_COPY.knownIKnowThis,
        );
  return h(
    "li",
    { class: rowClass },
    label,
    badge,
    icons,
    button,
    h("span", { class: "note" }, note),
    aliasLine,
  );
}

/**
 * One subject group: a collapsible details element, open by default, whose summary shows the
 * subject and the row count. Its rows are the group's list.
 */
function SubjectGroupView({
  group,
  handlers,
}: {
  group: SubjectGroup<ScanResultRow>;
  handlers: PanelHandlers;
}): JSX.Element {
  return h(
    "details",
    { class: "group", open: true },
    h("summary", null, group.subject, " ", h("span", { class: "cnt" }, String(group.rows.length))),
    h(
      "ul",
      { class: "rows" },
      group.rows.map((row, index) => h(ScanRow, { key: index, row, handlers })),
    ),
  );
}

export function ScanResultsView({
  status,
  rows,
  message,
  failedCount,
  topics,
  scanDisabledHint,
  handlers,
}: ScanResultsProps & { handlers: PanelHandlers }): JSX.Element {
  const [order, setOrder] = useState<SortOrder>("page");
  let body: JSX.Element;
  if (status === "empty") {
    body = h("p", { class: "empty" }, EMPTY);
  } else if (status === "loading") {
    // The scan strip above the frame owns the caption and the progress bar.
    body = h("p", { class: "loading" });
  } else if (status === "error") {
    body = h("p", { class: "banner err" }, message ?? ERROR);
  } else if (status === "offline") {
    body = h("p", { class: "banner warn" }, message ?? OFFLINE);
  } else {
    body = h(
      "div",
      { class: "sorted" },
      h(
        "div",
        { class: "sort" },
        h("span", { class: "sort-label" }, SORT_BY, " ", SORT_KEY),
        h(
          "button",
          { type: "button", class: "btn sort-up", "aria-pressed": String(order === "up"), onClick: () => setOrder("up") },
          SORT_UP,
        ),
        h(
          "button",
          { type: "button", class: "btn sort-down", "aria-pressed": String(order === "down"), onClick: () => setOrder("down") },
          SORT_DOWN,
        ),
      ),
      h(
        "div",
        { class: "groups" },
        groupBySubject(sortRows(rows, order)).map((group) =>
          h(SubjectGroupView, { key: group.subject, group, handlers }),
        ),
      ),
    );
  }
  const count = failedCount ?? 0;
  return h(
    "section",
    { class: "scan-results" },
    h(
      "button",
      {
        type: "button",
        class: "btn primary scan-page",
        disabled: scanDisabledHint !== undefined,
        onClick: () => void handlers.onScan(),
      },
      SCAN_PAGE,
    ),
    scanDisabledHint === undefined
      ? null
      : h("span", { class: "scan-page-hint" }, scanDisabledHint),
    body,
    count > 0 ? h("p", { class: "failed" }, `${FAILED} ${count}`) : null,
    topics === undefined
      ? null
      : h(
          "div",
          { class: "summary-segment" },
          h("h3", null, SUMMARY_TITLE),
          h(SummaryTopics, { topics, onAddTopic: undefined }),
        ),
  );
}

/**
 * Scan results: the Scan page button, then one body per state. Ready rows show the
 * concept label (clamped to two lines), its state badge and the "I know this" button. Scan page
 * always shows and calls onScan.
 */
export function renderScanResults(
  props: ScanResultsProps,
  handlers: PanelHandlers,
): HTMLElement {
  return mountPreact(ScanResultsView, { ...props, handlers });
}
