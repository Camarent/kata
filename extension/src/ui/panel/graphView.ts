import { Fragment, h, type JSX } from "preact";
import { mountPreact } from "../jsx/mount";
import type { GraphConceptOut, GraphTopicOut } from "../../coreClient";
import type { Schemas } from "../../generated/coreApi";
import type { SortOrder } from "../sortControl";
import { ConceptTooltip } from "../conceptTooltip";
import type { ReportSend } from "../reportWrong";

type GraphMentionOut = Schemas["GraphMentionOut"];
type GraphPointOut = Schemas["GraphPointOut"];

const TEXT_EMPTY = "No topics or concepts on this page yet.";
const TEXT_CONTEXT = "Context";
const TEXT_MENTIONED = "Mentioned";
const CORE_PRIORITY = "core";

/** The graph the view shows: the topic tree, the concepts with their points and contexts, and the mentions. */
export interface GraphViewData {
  topics: GraphTopicOut[];
  concepts: GraphConceptOut[];
  /** The page's own points (the claims the page makes), listed after the concepts. */
  points: GraphPointOut[];
  mentions: GraphMentionOut[];
  /** Sort direction of the point lists; unset means direct. */
  order?: SortOrder;
  /** Sends a Report wrong for a concept; unset means the concepts carry no control. */
  reportWrong?: ReportSend | undefined;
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

function renderConcept(concept: GraphConceptOut, order?: SortOrder, reportWrong?: ReportSend): JSX.Element {
  const points = sortPoints(concept.points, order);
  return h(
    "li",
    { key: concept.id, class: "graph-concept" },
    h("span", { class: "nm" }, concept.name),
    // References only: the explanation is already printed by renderPoint under each point.
    h(ConceptTooltip, {
      explanation: "",
      sources: points.flatMap((point) => (point.claim_source === null ? [] : [point.claim_source])),
      reportWrong: reportWrong === undefined ? undefined : { entity: "concept", entityId: concept.id, send: reportWrong },
    }),
    h(
      "ul",
      { class: "graph-points" },
      points.map(renderPoint),
    ),
    concept.contexts.length > 0
      ? h(
          "div",
          { class: "graph-ctx" },
          h("h4", null, TEXT_CONTEXT),
          h(
            "ul",
            null,
            concept.contexts.map((context) => h("li", null, context.text)),
          ),
        )
      : null,
  );
}

/** One topic: its heading, its concepts (full detail when the payload has it), then its child topics. */
function renderTopic(
  topic: GraphTopicOut,
  conceptsById: ReadonlyMap<number, GraphConceptOut>,
  order?: SortOrder,
  reportWrong?: ReportSend,
): JSX.Element {
  return h(
    "section",
    { class: "graph-topic" },
    h("h3", null, topic.name),
    h(
      "ul",
      null,
      topic.concepts.map((ref) => {
        const concept = conceptsById.get(ref.id);
        return concept
          ? renderConcept(concept, order, reportWrong)
          : h("li", { key: ref.id, class: "nm" }, ref.name);
      }),
    ),
    topic.children.map((child) => renderTopic(child, conceptsById, order, reportWrong)),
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

function GraphView(data: GraphViewData): JSX.Element {
  if (
    data.topics.length === 0 &&
    data.concepts.length === 0 &&
    data.points.length === 0 &&
    data.mentions.length === 0
  ) {
    return h("p", { class: "note graph-empty" }, TEXT_EMPTY);
  }
  const conceptsById = new Map(
    data.concepts.map((concept) => [concept.id, concept] as const),
  );
  const inTopic = topicConceptIds(data.topics);
  const orphans = data.concepts.filter((concept) => !inTopic.has(concept.id));
  return h(
    Fragment,
    null,
    data.topics.map((topic) => renderTopic(topic, conceptsById, data.order, data.reportWrong)),
    orphans.length > 0
      ? h("ul", { class: "graph-orphans" }, orphans.map((concept) => renderConcept(concept, data.order, data.reportWrong)))
      : null,
    data.points.length > 0
      ? h("ul", { class: "graph-points" }, sortPoints(data.points, data.order).map(renderPoint))
      : null,
    data.mentions.length > 0
      ? h(
          "section",
          { class: "graph-mentions" },
          h("h3", null, TEXT_MENTIONED),
          h(
            "ul",
            null,
            data.mentions.map((mention) => h("li", null, mention.name)),
          ),
        )
      : null,
  );
}

/** Graph view of one page: topics, concepts, points (core first), contexts and mentions. Text is escaped by Preact. */
export function renderGraphView(data: GraphViewData): HTMLElement {
  return mountPreact(GraphView, data);
}
