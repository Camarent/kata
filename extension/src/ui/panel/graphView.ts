import { Fragment, h, type JSX } from "preact";
import { useRef, useState } from "preact/hooks";
import { mountPreact } from "../jsx/mount";
import type { GraphConceptOut, GraphTopicOut } from "../../coreClient";
import type { GraphViewData } from "./graphViewTypes";
import {
  ConceptRow,
  byNameInOrder,
  countStates,
  renderPoint,
  sortConcepts,
  sortPoints,
  stateOf,
} from "./graphRows";

export type { GraphListActions, GraphViewData } from "./graphViewTypes";

const TEXT_EMPTY = "No topics or concepts on this page yet.";
const TEXT_MENTIONED = "Mentioned";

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
