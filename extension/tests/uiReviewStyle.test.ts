import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderReview } from "../src/ui/panel/review";
import { REVIEW_CSS } from "../src/ui/panel/reviewCss";
import type { ReviewHandlers } from "../src/types";
import type { ReviewRow } from "../src/messages";
import { REVIEW_TEXT } from "../src/ui/strings";

function handlers(overrides: Partial<ReviewHandlers> = {}): ReviewHandlers {
  return { onSet: vi.fn(async () => undefined), ...overrides };
}

function row(conceptId: number, label: string, area: string): ReviewRow {
  return { conceptId, label, state: null, evidence: "", area };
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** The rule body whose selector list contains `selector`, or undefined. */
function ruleBody(css: string, selector: string): string | undefined {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1].split(",").map((s) => s.trim());
    if (selectors.includes(selector)) return m[2];
  }
  return undefined;
}

let root: HTMLElement;

describe("review screen styling", () => {
  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("ties the visible search label to the search input", async () => {
    renderReview(root, [row(1, "Alpha", "Area")], handlers());
    await flush();
    const input = root.querySelector<HTMLInputElement>("input[type=search]");
    const field = input?.closest("label");
    expect(field).not.toBeNull();
    expect(field?.querySelector(".review-search-label")?.textContent).toBe(REVIEW_TEXT.searchLabel);
    expect(field?.control).toBe(input);
  });

  it("shows Quiz me, Collapse all and Expand all buttons", async () => {
    renderReview(root, [row(1, "Alpha", "Area")], handlers());
    await flush();
    const texts = [...root.querySelectorAll("button")].map((b) => b.textContent);
    expect(texts).toContain(REVIEW_TEXT.quiz);
    expect(texts).toContain(REVIEW_TEXT.collapseAll);
    expect(texts).toContain(REVIEW_TEXT.expandAll);
  });

  it("styles topic cards with a border and the filter row with flex-wrap, tokens only", () => {
    const area = ruleBody(REVIEW_CSS, ".review-tree .review-area");
    const toolbar = ruleBody(REVIEW_CSS, ".review-toolbar");
    expect(area).toMatch(/border:\s*1px solid var\(--color-border\)/);
    expect(toolbar).toMatch(/flex-wrap:\s*wrap/);
    expect(REVIEW_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
