import { describe, expect, it } from "vitest";
import { CARD_RULES_CSS } from "../src/ui/cardCss";
import { PANEL_RULES_CSS, STATUS_RULES_CSS } from "../src/ui/panelCss";
import { SHARED_RULES_CSS } from "../src/ui/sharedCss";
import { TOKENS_CSS } from "../src/ui/tokens";

/**
 * Properties whose values must come from the named type and spacing scale: font size, the margin, padding and
 * inset families (longhands such as margin-block-start included), gap with row-gap and column-gap, and the
 * position offsets left, right, top and bottom.
 *
 * Not checked, by design: sizes (width, height, min-height, min-width) and borders. A 36 px hit box
 * (touch target) and a 1 px border are not type or spacing values, so they are outside this check.
 */
const SCALED_PROPERTY =
  /^(font-size|(margin|padding|inset)(-[a-z]+)*|gap|row-gap|column-gap|left|right|top|bottom)$/;

/** Every `--name` defined in the tokens, written as the `var(--name)` a rule uses. */
function definedTokenReferences(tokensCss: string): Set<string> {
  const references = new Set<string>();
  for (const match of tokensCss.matchAll(/--([\w-]+):/g)) {
    references.add(`var(--${match[1] ?? ""})`);
  }
  return references;
}

/** The [property, value] pairs of the scaled properties; comments are removed first. */
function scaledDeclarations(css: string): Array<[string, string]> {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const found: Array<[string, string]> = [];
  for (const part of text.split(/[;{}]/)) {
    const colon = part.indexOf(":");
    if (colon < 0) continue;
    const property = part.slice(0, colon).trim();
    if (SCALED_PROPERTY.test(property))
      found.push([property, part.slice(colon + 1).trim()]);
  }
  return found;
}

/**
 * Literal values allowed on a scaled property, each with the reason it is not a scale step. Nothing else
 * is exempt: a raw px value on a scaled property fails the scale check.
 */
const ALLOWED_LITERALS: ReadonlyMap<string, string> = new Map([
  [
    "right: 20px",
    "the float card sits 20 px in from the viewport edge; no scale step matches",
  ],
  [
    "bottom: 20px",
    "the float card sits 20 px above the viewport edge; no scale step matches",
  ],
  [
    "bottom: -8px",
    "the speech-bubble tail hangs 8 px below the bubble; a negative offset is not a scale step",
  ],
  [
    "right: 30px",
    "the speech-bubble tail sits 30 px in from the bubble's right edge; no scale step matches",
  ],
  [
    "font-size: 20px",
    "the count tile numeral is 20 px; no type step matches and the tile size depends on it",
  ],
  [
    "top: -6px",
    "the popover caret straddles the popover top edge by half its 10 px square less the border; no spacing step matches",
  ],
  [
    "margin-left: auto",
    "the scan strip's first button is pushed to the row's end; an auto margin is a layout idiom, not a scale step",
  ],
  [
    "padding-left: 18px",
    "the top-gap list indent clears its bullet; no spacing step matches",
  ],
]);

/** The values on scaled properties that are neither a scale token, 0, a percentage nor an allowed literal. */
function looseValues(css: string, tokens: Set<string>): Set<string> {
  const loose = new Set<string>();
  for (const [property, value] of scaledDeclarations(css)) {
    // A var() reference is one operand, so calc(var(--a) + var(--b)) reads as its two tokens and not as fragments.
    for (const part of value.match(/var\([^)]*\)|[^\s()+]+/g) ?? []) {
      // A percentage places a box (top: 50%); it is not a size, so it is not on the length scale. calc is the operator, not a value.
      if (part === "0" || part === "calc" || part.endsWith("%") || tokens.has(part)) continue;
      const literal = `${property}: ${part}`;
      if (!ALLOWED_LITERALS.has(literal)) loose.add(literal);
    }
  }
  return loose;
}

/** The declaration block of the first rule whose selector is exactly `selector` in the CSS text. */
function ruleBody(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) return "";
  return css.slice(start, css.indexOf("}", start));
}

describe("tab labels at 390 px", () => {
  it("the tab host keeps its label on one line: white-space nowrap with overflow ellipsis", () => {
    // jsdom has no layout, so the check reads the rule text: the label must not wrap onto a second line.
    const body = ruleBody(PANEL_RULES_CSS, ".tabs wa-tab");
    expect(body).toMatch(/white-space:\s*nowrap/);
    expect(body).toMatch(/text-overflow:\s*ellipsis/);
  });
});

describe("panel and card type and spacing scale", () => {
  it("test_panel_css_only_uses_scale: every font-size, margin, padding and gap is a named token or 0", () => {
    const tokens = definedTokenReferences(TOKENS_CSS);
    // SHARED_RULES_CSS ships in the panel stylesheet too, so its values are on the scale as well.
    const css = SHARED_RULES_CSS + PANEL_RULES_CSS + STATUS_RULES_CSS;
    // The scan must see the rules it checks, or an empty result would pass for nothing.
    expect(scaledDeclarations(css).length).toBeGreaterThan(20);
    expect([...looseValues(css, tokens)]).toEqual([]);
  });

  it("test_card_css_only_uses_scale: the card, pin bar and popover rules use the same scale and allowed literals", () => {
    const tokens = definedTokenReferences(TOKENS_CSS);
    // The scan must see the rules it checks, or an empty result would pass for nothing.
    expect(scaledDeclarations(CARD_RULES_CSS).length).toBeGreaterThan(20);
    expect([...looseValues(CARD_RULES_CSS, tokens)]).toEqual([]);
  });
});
