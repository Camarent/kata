import { describe, expect, it } from "vitest";
import type { GraphConceptOut, GraphTopicOut } from "../src/coreClient";
import type { Schemas } from "../src/generated/coreApi";
import type { StudyReportIn } from "../src/coreClientStudy";
import { drawInScope } from "../src/ui/jsx/keptHosts";
import type { ReportSend } from "../src/ui/reportWrong";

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

function conceptNamed(id: number, name: string): GraphConceptOut {
  return { id, name, trust: "high", points: [], contexts: [], edges: [] };
}

function pageOf(concepts: GraphConceptOut[], reportWrong: ReportSend): GraphViewData {
  return {
    topics: [
      {
        id: 1,
        name: "Networking basics",
        concepts: concepts.map((concept) => ({ id: concept.id, name: concept.name, trust: "high" })),
        children: [],
      },
    ],
    concepts,
    points: [],
    mentions: [],
    reportWrong,
  };
}

/** Lets Preact flush its microtask re-renders and the resolved report promise. */
async function settle(): Promise<void> {
  for (let step = 0; step < 4; step++) await Promise.resolve();
}

function conceptRow(root: HTMLElement, name: string): HTMLElement | undefined {
  return Array.from(root.querySelectorAll<HTMLElement>("li.graph-concept")).find(
    (row) => row.querySelector(".nm")?.textContent === name,
  );
}

describe("renderGraphView report rows", () => {
  it("keeps a typed note and its Sent label on their concept when the concepts are reordered", async () => {
    const sent: StudyReportIn[] = [];
    const reportWrong: ReportSend = (input) => {
      sent.push(input);
      return Promise.resolve();
    };
    const handshake = conceptNamed(10, "TCP handshake");
    const routing = conceptNamed(11, "IP routing");
    const root = document.createElement("div");
    const first = drawInScope(root, "graph", () => renderGraphView(pageOf([handshake, routing], reportWrong)));
    root.replaceChildren(first);

    const handshakeRow = conceptRow(first, "TCP handshake");
    handshakeRow?.querySelector<HTMLButtonElement>(".report-wrong-button")?.click();
    await settle();
    const noteInput = handshakeRow?.querySelector<HTMLInputElement>(".report-wrong-note");
    if (noteInput === undefined || noteInput === null) throw new Error("the note field did not open");
    noteInput.value = "wrong year";
    noteInput.dispatchEvent(new Event("input"));
    await settle();
    handshakeRow?.querySelector<HTMLButtonElement>(".report-wrong-send")?.click();
    await settle();
    expect(sent).toEqual([{ entity: "concept", entity_id: 10, note: "wrong year" }]);
    expect(conceptRow(first, "TCP handshake")?.querySelector(".report-wrong-status")?.textContent).toBe("Sent");

    const second = drawInScope(root, "graph", () => renderGraphView(pageOf([routing, handshake], reportWrong)));
    expect(second).toBe(first);
    await settle();

    const movedRow = conceptRow(second, "TCP handshake");
    expect(movedRow?.querySelector<HTMLInputElement>(".report-wrong-note")?.value).toBe("wrong year");
    expect(movedRow?.querySelector(".report-wrong-status")?.textContent).toBe("Sent");
    expect(conceptRow(second, "IP routing")?.querySelector(".report-wrong-note")).toBeNull();
    expect(conceptRow(second, "IP routing")?.querySelector(".report-wrong-status")).toBeNull();
  });
});
