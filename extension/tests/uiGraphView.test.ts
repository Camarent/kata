import { describe, expect, it } from "vitest";
import type { GraphConceptOut, GraphTopicOut } from "../src/coreClient";
import type { Schemas } from "../src/generated/coreApi";

type GraphPointOut = Schemas["GraphPointOut"];
import { renderGraphView, type GraphViewData } from "../src/ui/panel/graphView";

function point(
  overrides: Partial<GraphPointOut> &
    Pick<GraphPointOut, "id" | "question" | "answer">,
): GraphPointOut {
  return {
    claim_source: null,
    priority: "detail",
    private: false,
    qtype: "fact",
    quote: "",
    trust: "high",
    ...overrides,
  };
}

const DETAIL_POINT = point({
  id: 2,
  question: "Why SYN?",
  answer: "To sync sequence numbers",
});
const CLAIM_POINT = point({
  id: 1,
  question: "What is a handshake?",
  answer: "Three packets",
  claim_source: "Chapter 3",
  priority: "core",
});
const PLAIN_CORE_POINT = point({
  id: 3,
  question: "Port?",
  answer: "Ports identify services",
  priority: "core",
});

const CONCEPT: GraphConceptOut = {
  id: 10,
  name: "TCP handshake",
  trust: "high",
  // Input order puts the detail point first: the view must still show core points first.
  points: [DETAIL_POINT, CLAIM_POINT, PLAIN_CORE_POINT],
  contexts: [{ id: 5, text: "Sent during connection setup" }],
  edges: [],
};

const TOPIC: GraphTopicOut = {
  id: 1,
  name: "Networking basics",
  concepts: [{ id: 10, name: "TCP handshake", trust: "high" }],
  children: [{ id: 2, name: "Transport layer", concepts: [], children: [] }],
};

const PAGE: GraphViewData = {
  topics: [TOPIC],
  concepts: [CONCEPT],
  points: [],
  mentions: [{ id: 7, name: "SYN flag", concept_id: 10 }],
};

function pointTexts(root: HTMLElement): string[] {
  return Array.from(
    root.querySelectorAll(".graph-point .graph-q"),
    (node) => node.textContent,
  );
}

describe("renderGraphView", () => {
  it("renders the topic, concept, point and context text of a fixture payload", () => {
    const root = renderGraphView(PAGE);

    const text = root.textContent;
    expect(text).toContain("Networking basics");
    expect(text).toContain("Transport layer");
    expect(text).toContain("TCP handshake");
    expect(text).toContain("Ports identify services");
    expect(text).toContain("Sent during connection setup");
    expect(text).toContain("SYN flag");
  });

  it("prefixes a claim point with According to and its source, and leaves a plain point without it", () => {
    const root = renderGraphView(PAGE);

    const answers = Array.from(
      root.querySelectorAll(".graph-point .graph-a"),
      (node) => node.textContent,
    );
    expect(answers).toContain("According to Chapter 3: Three packets");
    expect(answers).toContain("Ports identify services");
    expect(answers).not.toContain("According to null: Ports identify services");
    expect(
      answers.filter((answer) => answer.startsWith("According to")),
    ).toHaveLength(1);
    expect(answers).toContain("To sync sequence numbers");
  });

  it("renders the page's own points, core first, claim point with According to and plain point without", () => {
    const root = renderGraphView({
      topics: [],
      concepts: [],
      points: [DETAIL_POINT, CLAIM_POINT, PLAIN_CORE_POINT],
      mentions: [],
    });

    const list = root.querySelector("ul.graph-points");
    expect(list).not.toBeNull();
    const answers = Array.from(
      list?.querySelectorAll(".graph-point .graph-a") ?? [],
      (node) => node.textContent,
    );
    expect(answers).toEqual([
      "According to Chapter 3: Three packets",
      "Ports identify services",
      "To sync sequence numbers",
    ]);
  });

  it("lists core points before detail points in DOM order", () => {
    const root = renderGraphView(PAGE);

    expect(pointTexts(root)).toEqual([
      "What is a handshake?",
      "Port?",
      "Why SYN?",
    ]);
  });

  it("reverses the whole sorted point list in inverse order, core last", () => {
    const root = renderGraphView({ ...PAGE, order: "inverse" });

    expect(pointTexts(root)).toEqual([
      "Why SYN?",
      "Port?",
      "What is a handshake?",
    ]);
  });

  it("renders an answer holding an img tag with onerror as text, not as an element", () => {
    const hostile = point({
      id: 4,
      question: "Hostile?",
      answer: '<img src="x" onerror="alert(1)">',
      priority: "core",
    });
    const root = renderGraphView({
      topics: [],
      concepts: [{ ...CONCEPT, points: [hostile] }],
      points: [],
      mentions: [],
    });

    expect(root.querySelector("img")).toBeNull();
    expect(root.textContent).toContain('<img src="x" onerror="alert(1)">');
  });

  it("renders mentions when a payload has mentions only, without the empty-state line", () => {
    const root = renderGraphView({
      topics: [],
      concepts: [],
      points: [],
      mentions: [{ id: 1, name: "SYN flag", concept_id: null }],
    });

    expect(root.querySelector(".graph-empty")).toBeNull();
    expect(root.querySelector(".graph-mentions")?.textContent).toContain(
      "SYN flag",
    );
  });

  it("renders an empty-state line for an empty payload", () => {
    const root = renderGraphView({ topics: [], concepts: [], points: [], mentions: [] });

    expect(root.querySelector(".graph-empty")?.textContent).toBe(
      "No topics or concepts on this page yet.",
    );
    expect(root.querySelector(".graph-topic")).toBeNull();
  });
});
