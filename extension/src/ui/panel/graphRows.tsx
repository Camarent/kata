import { h, type JSX } from "preact";
import { useRef, useState } from "preact/hooks";
import type { GraphConceptOut } from "../../coreClient";
import type { Schemas } from "../../generated/coreApi";
import type { SortOrder } from "../sortControl";
import { ConceptTooltip } from "../conceptTooltip";
import type { ReviewState } from "../../messages";
import { STATE_LABEL } from "../stateMenu";
import type { GraphViewData } from "./graphViewTypes";

type GraphPointOut = Schemas["GraphPointOut"];

const TEXT_CONTEXT = "Context";
const TEXT_MORE = "More";
const TEXT_LOADING = "Loading the concept…";
const TEXT_ADD_LIST = "Add to list";
const TEXT_READ_FAILED = "Could not load this concept. Collapse and open it again to retry.";
const TEXT_HIDE = "Hide";
const TEXT_SHOW = "Show";
const CORE_PRIORITY = "core";
const STATE_RANK: Record<ReviewState, number> = { new: 0, learning: 1, known: 2 };

/** A row's detail read: nothing read yet, in flight, failed, or the concept as the core returned it. */
type ConceptDetail =
  | { kind: "unread" }
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "loaded"; concept: GraphConceptOut };

/** Sorts by name, then reverses the whole list for inverse. */
export function byNameInOrder<T extends { name: string }>(items: readonly T[], order?: SortOrder): T[] {
  const sorted = [...items].sort((a, b) => a.name.localeCompare(b.name));
  return order === "inverse" ? sorted.reverse() : sorted;
}

/** Mark state of a concept: learning or known when marked so, New otherwise. */
export function stateOf(states: ReadonlyMap<number, string> | undefined, conceptId: number): ReviewState {
  const state = states?.get(conceptId);
  return state === "learning" || state === "known" ? state : "new";
}

/** Relevance: New, then Learning, then Known, each by name; name: by name alone. Inverse reverses the whole list. */
export function sortConcepts(view: GraphViewData): GraphConceptOut[] {
  if (view.sort === "name") return byNameInOrder(view.concepts, view.order);
  const byRelevance = [...view.concepts].sort(
    (a, b) =>
      STATE_RANK[stateOf(view.conceptStates, a.id)] - STATE_RANK[stateOf(view.conceptStates, b.id)] ||
      a.name.localeCompare(b.name),
  );
  return view.order === "inverse" ? byRelevance.reverse() : byRelevance;
}

/** Core points come first in direct order and last in inverse; inverse reverses the whole sorted list, so the input order inside each group is reversed too. */
export function sortPoints(points: GraphPointOut[], order: SortOrder = "direct"): GraphPointOut[] {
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

export function renderPoint(point: GraphPointOut): JSX.Element {
  return h(
    "li",
    { class: "graph-point" },
    h("span", { class: "graph-q" }, point.question),
    h("span", { class: "graph-a" }, pointAnswer(point)),
  );
}

/** One concept row: a state icon, the name and a Show/Hide button. Expanded, it shows the definition, the points, the page contexts and a More disclosure with Report wrong. */
export function ConceptRow({ concept, view }: { concept: GraphConceptOut; view: GraphViewData }): JSX.Element {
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

/** Counts the page's concepts by mark state; a concept with no mark is New. */
export function countStates(concepts: GraphConceptOut[], states: GraphViewData["conceptStates"]): Record<ReviewState, number> {
  const counts: Record<ReviewState, number> = { new: 0, learning: 0, known: 0 };
  for (const concept of concepts) counts[stateOf(states, concept.id)] += 1;
  return counts;
}
