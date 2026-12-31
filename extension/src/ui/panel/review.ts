// Review screen: concepts grouped by area (collapsed, with counts), searchable and filterable,
// one row per concept with a local state menu (ui/stateMenu.ts). The tree is Preact; each row's
// state menu is the imperative element from renderStateMenu, attached once when the row mounts.
import { h, type JSX } from "preact";
import { useRef, useState } from "preact/hooks";
import { mountPreact } from "../jsx/mount";
import { SortControl, type SortOrder } from "../sortControl";
import { STATE_ORDER, renderStateMenu } from "../stateMenu";
import {
  CONCEPT_EVIDENCE_COPY,
  QUIZ_RUN_TEXT,
  REVIEW_PENDING_COPY,
  REVIEW_TEXT,
} from "../strings";
import { ConceptEvidence } from "./conceptEvidence";
import type { ConceptEvidenceView } from "../../sidepanelState";
import type { ReviewRow, ReviewState } from "../../messages";
import type { ReviewHandlers } from "../../types";
import {
  DEFAULT_REVIEW_SORT,
  type ReviewOrder,
  type ReviewSortChoice,
} from "../../coreClientTypes";

const SEARCH_LABEL = REVIEW_TEXT.searchLabel;
const COUNT_LABEL = REVIEW_TEXT.count;
const ONLY_PAGE_LABEL = REVIEW_TEXT.onlyPage;
const QUIZ_LABEL = REVIEW_TEXT.quiz;
const QUIZ_OFF = QUIZ_RUN_TEXT.offline;
const COLLAPSE_LABEL = REVIEW_TEXT.collapseAll;
const EXPAND_LABEL = REVIEW_TEXT.expandAll;
const STATE_TEXT: Record<ReviewState, string> = {
  new: REVIEW_TEXT.new,
  learning: REVIEW_TEXT.learning,
  known: REVIEW_TEXT.known,
};
const OTHER_AREA = REVIEW_PENDING_COPY.otherArea;
const NO_CONCEPTS = REVIEW_PENDING_COPY.noConceptsToReview;
const KEY_STATE: Record<string, ReviewState> = {
  "1": "known",
  "2": "learning",
  "3": "new",
};

/** Props of the review screen: its rows, the sort they are listed in, and the server state. */
export interface ReviewScreenProps {
  rows: ReviewRow[];
  sort: ReviewSortChoice;
  /** True while the server is down: Quiz me is disabled and says why. */
  serverDown?: boolean;
  /** The evidence open under one row, or null when no row has its evidence open. */
  evidence?: ConceptEvidenceView | null;
}

/** Direct is the ascending order of the core; inverse is descending. */
const toSortOrder = (order: ReviewOrder): SortOrder =>
  order === "asc" ? "direct" : "inverse";
const toReviewOrder = (order: SortOrder): ReviewOrder =>
  order === "direct" ? "asc" : "desc";

/** Render the review tree into `root`, replacing its content: areas start collapsed with counts. */
export function renderReview(
  root: HTMLElement,
  rows: ReviewRow[],
  handlers: ReviewHandlers,
  sort: ReviewSortChoice = DEFAULT_REVIEW_SORT,
  serverDown = false,
  evidence: ConceptEvidenceView | null = null,
): void {
  const host = mountPreact(ReviewView, {
    rows,
    handlers,
    sort,
    serverDown,
    evidence,
  });
  // A kept host already in place is not detached and re-appended, so it keeps its focus.
  if (root.firstElementChild !== host) root.replaceChildren(host);
}

/** Move focus to the first button of the neighbouring row. */
function focusNeighbour(item: HTMLElement, step: -1 | 1): void {
  const sibling =
    step === 1 ? item.nextElementSibling : item.previousElementSibling;
  sibling?.querySelector("wa-button")?.focus();
}

interface ReviewRowItemProps {
  row: ReviewRow;
  state: ReviewState | null;
  handlers: ReviewHandlers;
  onSaved: (conceptId: number, state: ReviewState) => void;
  /** The evidence open under the review screen; it shows here only when it is this row's. */
  evidence: ConceptEvidenceView | null;
}

/** One concept row: its label, the state menu drawn once into the menu host, and its evidence toggle. */
function ReviewRowItem({
  row,
  state,
  handlers,
  onSaved,
  evidence,
}: ReviewRowItemProps): JSX.Element {
  const shown = evidence !== null && evidence.conceptId === row.conceptId ? evidence : null;
  const itemRef = useRef<HTMLLIElement>(null);
  const saving = useRef(false);
  const current = useRef(state);

  const choose = async (next: ReviewState): Promise<void> => {
    if (saving.current) return;
    saving.current = true;
    const buttons = [...(itemRef.current?.querySelectorAll("wa-button") ?? [])];
    for (const button of buttons) button.toggleAttribute("disabled", true);
    try {
      await handlers.onSet(row.conceptId, next);
      current.current = next;
      onSaved(row.conceptId, next);
      // An open evidence shows the state the row was set to, so it loads again. Asked at save end, since
      // the owner may open this row's evidence during the save. The handler ignores a closed evidence.
      void handlers.onReloadEvidence?.(row.conceptId);
    } finally {
      saving.current = false;
      for (const button of buttons) {
        button.toggleAttribute("disabled", false);
        button.setAttribute(
          "aria-pressed",
          String(button.classList.contains(`state-${current.current ?? ""}`)),
        );
      }
    }
  };

  // Ref callbacks run on every render. The menu's own host is made once and then redrawn in place on
  // every render, so the pressed button follows the current state and focus stays on the same button.
  const attachMenu = (host: HTMLElement | null): void => {
    if (host === null) return;
    current.current = state;
    const drawn = host.firstElementChild;
    const menuHost =
      drawn instanceof HTMLElement
        ? drawn
        : host.appendChild(document.createElement("div"));
    const menu = renderStateMenu(state, choose, "wa-button", false, menuHost);
    menu.setAttribute("aria-label", `State of ${row.label}`);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (itemRef.current)
        focusNeighbour(itemRef.current, event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    const keyState = KEY_STATE[event.key];
    if (keyState !== undefined) {
      event.preventDefault();
      // The state button's click runs the menu's own handler, so a rejected key shows its note there.
      itemRef.current
        ?.querySelector<HTMLElement>(`.state-${keyState}`)
        ?.click();
    }
  };

  const stateWord =
    state === null ? CONCEPT_EVIDENCE_COPY.noState : STATE_TEXT[state];
  return h(
    "li",
    { class: "review-row", ref: itemRef, onKeyDown },
    h("span", { class: "label" }, row.label),
    h("div", { class: "review-menu", ref: attachMenu }),
    h(
      "button",
      {
        type: "button",
        class: "evidence-toggle",
        "aria-expanded": String(shown !== null),
        "aria-label": CONCEPT_EVIDENCE_COPY.toggleName(row.label),
        onClick: () => void handlers.onToggleEvidence?.(row.conceptId),
      },
      CONCEPT_EVIDENCE_COPY.toggle(stateWord),
    ),
    shown === null
      ? null
      : h(ConceptEvidence, {
          record: shown.record,
          error: shown.error,
          onRetry: () => void handlers.onReloadEvidence?.(row.conceptId),
        }),
  );
}

interface SavedStates {
  rows: ReviewRow[];
  states: ReadonlyMap<number, ReviewState>;
}

interface ReviewViewProps {
  rows: ReviewRow[];
  handlers: ReviewHandlers;
  sort: ReviewSortChoice;
  serverDown: boolean;
  evidence: ConceptEvidenceView | null;
}

/** Review tree: toolbar (search, quiz, collapse and expand, state filters, only-on-page), total, then one details per area. */
function ReviewView({
  rows,
  handlers,
  sort,
  serverDown,
  evidence,
}: ReviewViewProps): JSX.Element {
  const [query, setQuery] = useState("");
  const [stateFilter, setStateFilter] = useState<ReadonlySet<ReviewState>>(
    new Set(),
  );
  const [onlyPage, setOnlyPage] = useState(false);
  const [openAreas, setOpenAreas] = useState<ReadonlySet<string>>(new Set());
  // Rows saved since the last filter change stay listed, so a row does not vanish under the keyboard focus.
  const [pinned, setPinned] = useState<ReadonlySet<number>>(new Set());
  // States saved here override the rows they were saved against; a new rows prop drops them, so the caller's rows show again.
  const [saved, setSaved] = useState<SavedStates>(() => ({
    rows,
    states: new Map(),
  }));
  const savedStates: ReadonlyMap<number, ReviewState> =
    saved.rows === rows ? saved.states : new Map();

  if (rows.length === 0) return h("p", null, NO_CONCEPTS);

  const stateOf = (row: ReviewRow): ReviewState | null =>
    savedStates.get(row.conceptId) ?? row.state ?? null;
  const matches = (row: ReviewRow): boolean => {
    if (pinned.has(row.conceptId)) return true;
    const state = stateOf(row);
    if (onlyPage && row.onPage !== true) return false;
    if (stateFilter.size > 0 && (state === null || !stateFilter.has(state)))
      return false;
    return row.label.toLowerCase().includes(query.trim().toLowerCase());
  };
  const visible = rows.filter(matches);
  const byArea = new Map<string, ReviewRow[]>();
  for (const row of visible) {
    const name = row.area ?? OTHER_AREA;
    byArea.set(name, [...(byArea.get(name) ?? []), row]);
  }
  const setAreaOpen = (name: string, open: boolean): void => {
    setOpenAreas((previous) => {
      const next = new Set(previous);
      if (open) next.add(name);
      else next.delete(name);
      return next;
    });
  };
  const setAll = (open: boolean): void =>
    setOpenAreas(new Set(open ? byArea.keys() : []));
  const toggleState = (state: ReviewState): void => {
    setPinned(new Set());
    setStateFilter((previous) => {
      const next = new Set(previous);
      if (next.has(state)) next.delete(state);
      else next.add(state);
      return next;
    });
  };
  // Ref callbacks run on every render: the sort control is redrawn in place, so it shows the current sort.
  const attachSort = (host: HTMLElement | null): void => {
    if (host === null) return;
    mountPreact(
      SortControl<ReviewSortChoice["sort"]>,
      {
        sort: sort.sort,
        order: toSortOrder(sort.order),
        onChange: (key, order) =>
          void handlers.onSort?.({ sort: key, order: toReviewOrder(order) }),
      },
      host,
    );
  };
  const onSaved = (conceptId: number, state: ReviewState): void => {
    setSaved((previous) => ({
      rows,
      states: new Map<number, ReviewState>(
        previous.rows === rows ? previous.states : [],
      ).set(conceptId, state),
    }));
    setPinned((previous) => new Set(previous).add(conceptId));
  };

  return h(
    "div",
    null,
    h(
      "div",
      { class: "review-toolbar" },
      h(
        "label",
        { class: "review-search-field" },
        h("span", { class: "review-search-label" }, SEARCH_LABEL),
        h("input", {
          type: "search",
          class: "review-search",
          onInput: (event: Event) => {
            setPinned(new Set());
            setQuery((event.currentTarget as HTMLInputElement).value);
          },
        }),
      ),
      h("div", { class: "sort-row", ref: attachSort }),
      h(
        "button",
        {
          type: "button",
          class: "btn quiz",
          disabled: serverDown,
          onClick: () => handlers.onQuiz?.(),
        },
        QUIZ_LABEL,
      ),
      h(
        "button",
        {
          type: "button",
          class: "btn collapse-all",
          onClick: () => setAll(false),
        },
        COLLAPSE_LABEL,
      ),
      h(
        "button",
        {
          type: "button",
          class: "btn expand-all",
          onClick: () => setAll(true),
        },
        EXPAND_LABEL,
      ),
      ...STATE_ORDER.map((state) =>
        h(
          "button",
          {
            key: state,
            type: "button",
            class: `btn filter-button filter-${state}`,
            "aria-pressed": stateFilter.has(state),
            onClick: () => toggleState(state),
          },
          STATE_TEXT[state],
        ),
      ),
      h(
        "label",
        { class: "only-page" },
        h("input", {
          type: "checkbox",
          checked: onlyPage,
          onChange: (event: Event) => {
            setPinned(new Set());
            setOnlyPage((event.currentTarget as HTMLInputElement).checked);
          },
        }),
        ONLY_PAGE_LABEL,
      ),
    ),
    serverDown ? h("p", { class: "server-down" }, QUIZ_OFF) : null,
    h(
      "p",
      { class: "review-total" },
      COUNT_LABEL.replace("N", String(visible.length)).replace(
        "M",
        String(rows.length),
      ),
    ),
    h(
      "div",
      { class: "review-tree" },
      ...[...byArea].map(([name, areaRows]) => {
        const counts = STATE_ORDER.map(
          (state) =>
            `${STATE_TEXT[state]} ${areaRows.filter((r) => stateOf(r) === state).length}`,
        ).join(", ");
        return h(
          "details",
          {
            key: name,
            class: "review-area",
            open: openAreas.has(name),
            onToggle: (event: Event) =>
              setAreaOpen(
                name,
                (event.currentTarget as HTMLDetailsElement).open,
              ),
          },
          h("summary", null, `${name} (${areaRows.length}) ${counts}`),
          h(
            "ul",
            { class: "review" },
            ...areaRows.map((row) =>
              h(ReviewRowItem, {
                key: row.conceptId,
                row,
                state: stateOf(row),
                handlers,
                onSaved,
                evidence,
              }),
            ),
          ),
        );
      }),
    ),
  );
}
