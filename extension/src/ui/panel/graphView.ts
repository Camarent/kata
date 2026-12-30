import { Fragment, h, type JSX } from "preact";
import { useRef, useState } from "preact/hooks";
import { mountPreact } from "../jsx/mount";
import type { GraphConceptOut, GraphTopicOut } from "../../coreClient";
import type { Schemas } from "../../generated/coreApi";
import type { SortKey, SortOrder } from "../sortControl";
import { ConceptTooltip } from "../conceptTooltip";
import type { ReportSend } from "../reportWrong";
import type { ReviewState } from "../../messages";
import { STATE_LABEL } from "../stateMenu";

type GraphMentionOut = Schemas["GraphMentionOut"];
type GraphPointOut = Schemas["GraphPointOut"];

const TEXT_EMPTY = "No topics or concepts on this page yet.";
const TEXT_CONTEXT = "Context";
const TEXT_MENTIONED = "Mentioned";
const TEXT_SHOW = "Show";
const TEXT_HIDE = "Hide";
const TEXT_MORE = "More";
const TEXT_LOADING = "Loading the concept…";
const TEXT_ADD_LIST = "Add to list";
const TEXT_READ_FAILED = "Could not load this concept. Collapse and open it again to retry.";
const CORE_PRIORITY = "core";
const STATE_RANK: Record<ReviewState, number> = { new: 0, learning: 1, known: 2 };

/**
 * Opens the list picker in `body` for `conceptIds`. A pick adds them to the list and calls `onAdded` with the list
 * name, then `close`; Cancel calls `close` only.
 */
export interface GraphListActions {
  pickList: (
    body: HTMLElement,
    conceptIds: number[],
    close: () => void,
    onAdded: (listName: string) => void,
  ) => void;
}

/** The graph the view shows: the topic tree, the concepts with their contexts, the page's points and the mentions. */
export interface GraphViewData {
  /** The counts line, Add to list on each row and Learn the N new; unset in exam mode, which shows none of them. */
  listActions?: GraphListActions | undefined;
  topics: GraphTopicOut[];
  /** The page's concepts; a row reads its points on first expand through readConcept. */
  concepts: GraphConceptOut[];
  /** The page's own points (the claims the page makes), listed after the concepts. */
  points: GraphPointOut[];
  mentions: GraphMentionOut[];
  /** Mark state by concept id; a concept with no entry is New. */
  conceptStates?: ReadonlyMap<number, string> | undefined;
  /** Definition by concept id; a concept with no entry shows none. */
  definitions?: ReadonlyMap<number, string> | undefined;
  /** Concept sort: relevance (New, Learning, Known, then name), name, or topic (rows under topic headings). Unset means relevance. */
  sort?: SortKey | undefined;
  /** Sort direction; unset means direct. */
  order?: SortOrder | undefined;
  /** Reads one concept's points on its first expand; unset means the rows show no points. */
  readConcept?: ((conceptId: number) => Promise<GraphConceptOut>) | undefined;
  /** Sends a Report wrong for a concept; unset means the expanded rows carry no control. */
  reportWrong?: ReportSend | undefined;
}

/** A row's detail read: nothing read yet, in flight, failed, or the concept as the core returned it. */
type ConceptDetail =
  | { kind: "unread" }
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "loaded"; concept: GraphConceptOut };

/** Sorts by name, then reverses the whole list for inverse. */
function byNameInOrder<T extends { name: string }>(items: readonly T[], order?: SortOrder): T[] {
  const sorted = [...items].sort((a, b) => a.name.localeCompare(b.name));
  return order === "inverse" ? sorted.reverse() : sorted;
}

/** Mark state of a concept: learning or known when marked so, New otherwise. */
export function stateOf(states: ReadonlyMap<number, string> | undefined, conceptId: number): ReviewState {
  const state = states?.get(conceptId);
  return state === "learning" || state === "known" ? state : "new";
}

/** Relevance: New, then Learning, then Known, each by name; name: by name alone. Inverse reverses the whole list. */
function sortConcepts(view: GraphViewData): GraphConceptOut[] {
  if (view.sort === "name") return byNameInOrder(view.concepts, view.order);
  const byRelevance = [...view.concepts].sort(
    (a, b) =>
      STATE_RANK[stateOf(view.conceptStates, a.id)] - STATE_RANK[stateOf(view.conceptStates, b.id)] ||
      a.name.localeCompare(b.name),
  );
  return view.order === "inverse" ? byRelevance.reverse() : byRelevance;
}

/** Core points come first in direct order and last in inverse; inverse reverses the whole sorted list, so the input order inside each group is reversed too. */
function sortPoints(points: GraphPointOut[], order: SortOrder = "direct"): GraphPointOut[] {
  const sorted = [...points].sort((a, b) => corePriority(a) - corePriority(b));
  return order === "inverse" ? sorted.reverse() : sorted;
}

function corePriority(point: GraphPointOut): number {
  return point.priority === CORE_PRIORITY ? 0 : 1;
}

/** A claim point (it has a claim_source) reads "According to <source>: <answer>"; a plain point is the answer. */
function pointAnswer(point: GraphPointOut): string {
  return point.claim_source === null
    ? point.answer
    : `According to ${point.claim_source}: ${point.answer}`;
}

function renderPoint(point: GraphPointOut): JSX.Element {
  return h(
    "li",
    { class: "graph-point" },
    h("span", { class: "graph-q" }, point.question),
    h("span", { class: "graph-a" }, pointAnswer(point)),
  );
}

/** One concept row: a state icon, the name and a Show/Hide button. Expanded, it shows the definition, the points, the page contexts and a More disclosure with Report wrong. */
function ConceptRow({ concept, view }: { concept: GraphConceptOut; view: GraphViewData }): JSX.Element {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<ConceptDetail>({ kind: "unread" });
  const [picking, setPicking] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  const listActions = view.listActions;
  const addToList = (): void => {
    const body = pickerRef.current;
    if (listActions === undefined || body === null) return;
    setPicking(true);
    listActions.pickList(body, [concept.id], () => setPicking(false), () => undefined);
  };
  const state = stateOf(view.conceptStates, concept.id);
  const toggle = (): void => {
    const next = !open;
    setOpen(next);
    const { readConcept } = view;
    if (!next || readConcept === undefined) return;
    if (detail.kind !== "unread" && detail.kind !== "failed") return;
    setDetail({ kind: "loading" });
    void readConcept(concept.id).then(
      (loaded) => setDetail({ kind: "loaded", concept: loaded }),
      () => setDetail({ kind: "failed" }),
    );
  };
  const points = sortPoints(detail.kind === "loaded" ? detail.concept.points : [], view.order);
  const sources = points.flatMap((point) => (point.claim_source === null ? [] : [point.claim_source]));
  const definition = view.definitions?.get(concept.id);
  const reportWrong = view.reportWrong;
  return h(
    "li",
    { class: "graph-concept" },
    h("span", { class: "graph-state", role: "img", "data-state": state, "aria-label": STATE_LABEL[state] }),
    h("span", { class: "nm" }, concept.name),
    listActions === undefined
      ? null
      : h("button", { type: "button", class: "graph-add-list", onClick: addToList }, TEXT_ADD_LIST),
    h(
      "button",
      { type: "button", class: "graph-toggle", "aria-expanded": open ? "true" : "false", onClick: toggle },
      open ? TEXT_HIDE : TEXT_SHOW,
    ),
    listActions === undefined
      ? null
      : h("div", { class: "graph-picker", ref: pickerRef, hidden: !picking }),
    open
      ? h(
          "div",
          { class: "graph-detail" },
          definition === undefined ? null : h("p", { class: "definition" }, definition),
          detail.kind === "loading" ? h("p", { class: "note" }, TEXT_LOADING) : null,
          detail.kind === "failed" ? h("p", { class: "note graph-error" }, TEXT_READ_FAILED) : null,
          points.length > 0 ? h("ul", { class: "graph-points" }, points.map(renderPoint)) : null,
          concept.contexts.length > 0
            ? h(
                "div",
                { class: "graph-ctx" },
                h("h4", null, TEXT_CONTEXT),
                h("ul", null, concept.contexts.map((context) => h("li", null, context.text))),
              )
            : null,
          reportWrong !== undefined || sources.length > 0
            ? h(
                "details",
                { class: "graph-more" },
                h("summary", null, TEXT_MORE),
                // References only: the definition is printed above, the points under it.
                h(ConceptTooltip, {
                  explanation: "",
                  sources,
                  reportWrong:
                    reportWrong === undefined ? undefined : { entity: "concept", entityId: concept.id, send: reportWrong },
                }),
              )
            : null,
        )
      : null,
  );
}

/** One topic: its heading, its concept rows in name order, then its child topics. */
function renderTopic(
  topic: GraphTopicOut,
  conceptsById: ReadonlyMap<number, GraphConceptOut>,
  view: GraphViewData,
): JSX.Element {
  return h(
    "section",
    { class: "graph-topic" },
    h("h3", null, topic.name),
    h(
      "ul",
      null,
      byNameInOrder(topic.concepts, view.order).map((ref) => {
        const concept = conceptsById.get(ref.id);
        return concept
          ? h(ConceptRow, { key: ref.id, concept, view })
          : h("li", { key: ref.id, class: "nm" }, ref.name);
      }),
    ),
    topic.children.map((child) => renderTopic(child, conceptsById, view)),
  );
}

function topicConceptIds(topics: GraphTopicOut[]): Set<number> {
  const ids = new Set<number>();
  for (const topic of topics) {
    for (const ref of topic.concepts) ids.add(ref.id);
    for (const id of topicConceptIds(topic.children)) ids.add(id);
  }
  return ids;
}

/** The list picker's outcome line after Learn the N new: the list the concepts went to. */
interface LearnAdded {
  listName: string;
  count: number;
}

/** Counts the page's concepts by mark state; a concept with no mark is New. */
function countStates(concepts: GraphConceptOut[], states: GraphViewData["conceptStates"]): Record<ReviewState, number> {
  const counts: Record<ReviewState, number> = { new: 0, learning: 0, known: 0 };
  for (const concept of concepts) counts[stateOf(states, concept.id)] += 1;
  return counts;
}

function GraphView(view: GraphViewData): JSX.Element {
  const [learning, setLearning] = useState(false);
  const [added, setAdded] = useState<LearnAdded | null>(null);
  const learnPickerRef = useRef<HTMLDivElement>(null);
  if (
    view.topics.length === 0 &&
    view.concepts.length === 0 &&
    view.points.length === 0 &&
    view.mentions.length === 0
  ) {
    return h("p", { class: "note graph-empty" }, TEXT_EMPTY);
  }
  const conceptsById = new Map(view.concepts.map((concept) => [concept.id, concept] as const));
  const byTopic = view.sort === "topic";
  const inTopic = topicConceptIds(view.topics);
  const orphans = view.concepts.filter((concept) => !inTopic.has(concept.id));
  const { listActions } = view;
  const counts = countStates(view.concepts, view.conceptStates);
  const newIds = view.concepts
    .filter((concept) => stateOf(view.conceptStates, concept.id) === "new")
    .map((concept) => concept.id);
  const learnNew = (): void => {
    const body = learnPickerRef.current;
    if (listActions === undefined || body === null) return;
    setLearning(true);
    listActions.pickList(
      body,
      newIds,
      () => setLearning(false),
      (listName) => setAdded({ listName, count: newIds.length }),
    );
  };
  const countsLine =
    listActions === undefined
      ? null
      : h(
          Fragment,
          null,
          h(
            "p",
            { class: "graph-counts" },
            `${view.concepts.length} concepts: ${counts.new} new, ${counts.learning} learning, ${counts.known} known`,
          ),
          newIds.length === 0
            ? null
            : h("button", { type: "button", class: "graph-learn", onClick: learnNew }, `Learn the ${newIds.length} new`),
          h("div", { class: "graph-picker", ref: learnPickerRef, hidden: !learning }),
          added === null
            ? null
            : h(
                "p",
                { class: "note graph-added" },
                `Added ${added.count} concepts to ${added.listName}. The course is made under Goals.`,
              ),
        );
  return h(
    Fragment,
    null,
    countsLine,
    byTopic
      ? [
          view.topics.map((topic) => renderTopic(topic, conceptsById, view)),
          orphans.length > 0
            ? h("ul", { class: "graph-orphans" }, orphans.map((concept) => h(ConceptRow, { key: concept.id, concept, view })))
            : null,
        ]
      : view.concepts.length > 0
        ? h("ul", { class: "graph-concepts" }, sortConcepts(view).map((concept) => h(ConceptRow, { key: concept.id, concept, view })))
        : null,
    view.points.length > 0
      ? h("ul", { class: "graph-points" }, sortPoints(view.points, view.order).map(renderPoint))
      : null,
    view.mentions.length > 0
      ? h(
          "section",
          { class: "graph-mentions" },
          h("h3", null, TEXT_MENTIONED),
          h(
            "ul",
            null,
            view.mentions.map((mention) => h("li", null, mention.name)),
          ),
        )
      : null,
  );
}

/**
 * Graph view of one page: concept rows (relevance, name or topic order), the page's points (core first) and the mentions.
 * Text is escaped by Preact. Pass the host kept from an earlier draw to keep the open rows across the redraw.
 */
export function renderGraphView(data: GraphViewData, host?: HTMLElement): HTMLElement {
  return mountPreact(GraphView, data, host);
}
