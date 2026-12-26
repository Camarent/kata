import { describe, expect, it } from "vitest";
import { h, renderCard } from "./helpers/preact";
import { CardSummary, type CardSummaryActions } from "../src/ui/card/cardSummary";
import { renderSummaryPanel } from "../src/ui/panel/summaryPanel";
import { conceptCountLabel, TOPIC_LIST_HEADING } from "../src/ui/summaryText";

const actions: CardSummaryActions = { onOpenInPanel: () => {}, onBack: () => {}, onCollapse: () => {} };

const cardWithTopics = (topics: string[]): HTMLElement =>
  renderCard(h(CardSummary, { status: { kind: "ready", text: "Page text.", topics }, actions }));

const panelWithTopics = (topics: { name: string; conceptCount: number }[]): HTMLElement =>
  renderSummaryPanel({ status: "ready", topics });

const rowCounts = (root: HTMLElement): string[] =>
  [...root.querySelectorAll(".cnt")].map((node) => node.textContent ?? "");

describe("summary says what the topic list shows", () => {
  it("panel heading names the topic list and the concept counts", () => {
    const panel = panelWithTopics([{ name: "Networking basics", conceptCount: 3 }]);
    const headings = [...panel.querySelectorAll("h3")].map((node) => node.textContent);
    expect(headings).toContain(TOPIC_LIST_HEADING);
  });

  it("panel row reads the concept count with the unit word", () => {
    const panel = panelWithTopics([
      { name: "Networking basics", conceptCount: 3 },
      { name: "SYN-ACK", conceptCount: 1 },
    ]);
    expect(rowCounts(panel)).toEqual(["3 concepts on this page", "1 concept on this page"]);
  });

  it("card heading names the topic list the same way as the panel", () => {
    const card = cardWithTopics(["Networking basics"]);
    const headings = [...card.querySelectorAll("h3")].map((node) => node.textContent);
    expect(headings).toContain(TOPIC_LIST_HEADING);
  });

  it("conceptCountLabel uses the singular for exactly one concept", () => {
    expect(conceptCountLabel(1)).toBe("1 concept on this page");
    expect(conceptCountLabel(0)).toBe("0 concepts on this page");
    expect(conceptCountLabel(2)).toBe("2 concepts on this page");
  });
});
