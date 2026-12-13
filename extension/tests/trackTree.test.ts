import { describe, expect, it } from "vitest";
import {
  buildTree,
  removeNode,
  selectedConceptIds,
  type TrackTreeInput,
} from "../src/trackTree";

const CONCEPTS: readonly TrackTreeInput[] = [
  { id: 1, label: "Ohm", topic: "Circuits", area: "Physics" },
  { id: 2, label: "Volt", topic: "Circuits", area: "Physics" },
  { id: 3, label: "Mitosis", topic: "Cells", area: "Biology" },
];

describe("buildTree", () => {
  it("groups concepts into area, topic and concept in input order", () => {
    const tree = buildTree(CONCEPTS);
    expect(tree).toEqual([
      {
        area: "Physics",
        topics: [
          {
            topic: "Circuits",
            concepts: [
              { id: 1, label: "Ohm" },
              { id: 2, label: "Volt" },
            ],
          },
        ],
      },
      {
        area: "Biology",
        topics: [{ topic: "Cells", concepts: [{ id: 3, label: "Mitosis" }] }],
      },
    ]);
  });

  it("keeps labels with markup as plain strings", () => {
    const tree = buildTree([
      { id: 7, label: "<b>bold</b> & <i>", topic: "T", area: "A" },
    ]);
    expect(tree[0]?.topics[0]?.concepts[0]?.label).toBe("<b>bold</b> & <i>");
  });

  it("gives an empty tree for no concepts", () => {
    expect(buildTree([])).toEqual([]);
  });
});

describe("removeNode", () => {
  it("removes a single concept and keeps the ids of the rest", () => {
    const tree = removeNode(buildTree(CONCEPTS), {
      level: "concept",
      area: "Physics",
      topic: "Circuits",
      conceptId: 1,
    });
    expect(selectedConceptIds(tree)).toEqual([2, 3]);
  });

  it("removes a topic and keeps the ids of the rest", () => {
    const tree = removeNode(buildTree(CONCEPTS), {
      level: "topic",
      area: "Physics",
      topic: "Circuits",
    });
    expect(selectedConceptIds(tree)).toEqual([3]);
    expect(tree.map((area) => area.area)).toEqual(["Biology"]);
  });

  it("removes an area and keeps the ids of the rest", () => {
    const tree = removeNode(buildTree(CONCEPTS), {
      level: "area",
      area: "Physics",
    });
    expect(selectedConceptIds(tree)).toEqual([3]);
    expect(tree.map((area) => area.area)).toEqual(["Biology"]);
  });

  it("drops a topic and an area left empty by removing their last concept", () => {
    const tree = removeNode(buildTree(CONCEPTS), {
      level: "concept",
      area: "Biology",
      topic: "Cells",
      conceptId: 3,
    });
    expect(tree.map((area) => area.area)).toEqual(["Physics"]);
    expect(selectedConceptIds(tree)).toEqual([1, 2]);
  });

  it("does not change the tree it is given", () => {
    const tree = buildTree(CONCEPTS);
    removeNode(tree, { level: "area", area: "Physics" });
    expect(selectedConceptIds(tree)).toEqual([1, 2, 3]);
  });
});

describe("selectedConceptIds", () => {
  it("gives no ids for an empty tree", () => {
    expect(selectedConceptIds(buildTree([]))).toEqual([]);
  });
});
