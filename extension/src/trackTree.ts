/** One concept as the track tree reads it: its id and the label shown on its row. */
export interface TrackTreeConcept {
  readonly id: number;
  readonly label: string;
}

/** One topic of an area and the concepts under it. */
export interface TrackTreeTopic {
  readonly topic: string;
  readonly concepts: readonly TrackTreeConcept[];
}

/** One area of the tree and the topics under it. */
export interface TrackTreeArea {
  readonly area: string;
  readonly topics: readonly TrackTreeTopic[];
}

/** Area > topic > concept tree. Pure data: every function returns a new tree. */
export type TrackTree = readonly TrackTreeArea[];

/** A concept row as the core lists it: its area and topic names next to its id and label. */
export interface TrackTreeInput {
  readonly id: number;
  readonly label: string;
  readonly topic: string;
  readonly area: string;
}

/** Address of a branch or a single item: `area` alone, then `area` + `topic`, then the concept too. */
export type TrackTreePath =
  | { readonly level: "area"; readonly area: string }
  | { readonly level: "topic"; readonly area: string; readonly topic: string }
  | {
      readonly level: "concept";
      readonly area: string;
      readonly topic: string;
      readonly conceptId: number;
    };

/**
 * Group concepts into area > topic > concept, keeping the input order at every level.
 * Labels are plain strings; nothing in them is parsed as markup.
 */
export function buildTree(concepts: readonly TrackTreeInput[]): TrackTree {
  // Maps keep insertion order, so areas and topics stay in the order the input first names them.
  const areas = new Map<string, Map<string, TrackTreeConcept[]>>();
  for (const concept of concepts) {
    let topics = areas.get(concept.area);
    if (topics === undefined) {
      topics = new Map();
      areas.set(concept.area, topics);
    }
    let topicConcepts = topics.get(concept.topic);
    if (topicConcepts === undefined) {
      topicConcepts = [];
      topics.set(concept.topic, topicConcepts);
    }
    topicConcepts.push({ id: concept.id, label: concept.label });
  }
  return [...areas].map(([area, topics]) => ({
    area,
    topics: [...topics].map(([topic, topicConcepts]) => ({ topic, concepts: topicConcepts })),
  }));
}

/**
 * Remove the branch or single item at `path`. Parents left empty are removed too, so an
 * emptied topic or area does not stay as a blank row. A path that matches nothing returns
 * the tree unchanged in content.
 */
export function removeNode(tree: TrackTree, path: TrackTreePath): TrackTree {
  if (path.level === "area") {
    return tree.filter((area) => area.area !== path.area);
  }
  return tree.flatMap((area) => {
    if (area.area !== path.area) {
      return [area];
    }
    const topics = area.topics.flatMap((topic) => {
      if (topic.topic !== path.topic) {
        return [topic];
      }
      if (path.level === "topic") {
        return [];
      }
      const concepts = topic.concepts.filter(
        (concept) => concept.id !== path.conceptId,
      );
      return concepts.length === 0 ? [] : [{ topic: topic.topic, concepts }];
    });
    return topics.length === 0 ? [] : [{ area: area.area, topics }];
  });
}

/** Ids of every concept in the tree, in tree order. */
export function selectedConceptIds(tree: TrackTree): number[] {
  return tree.flatMap((area) =>
    area.topics.flatMap((topic) => topic.concepts.map((concept) => concept.id)),
  );
}
