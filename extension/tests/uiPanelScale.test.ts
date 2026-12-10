import { describe, expect, it } from "vitest";
import { PANEL_RULES_CSS, STATUS_RULES_CSS } from "../src/ui/panelCss";
import { SHARED_RULES_CSS } from "../src/ui/sharedCss";
import { TOKENS_CSS } from "../src/ui/tokens";

/**
 * Properties whose values must come from the named type and spacing scale: font size, the margin, padding and
 * inset families (longhands such as margin-block-start included), gap with row-gap and column-gap, and the
 * position offsets left, right, top and bottom.
 */
const SCALED_PROPERTY = /^(font-size|(margin|padding|inset)(-[a-z]+)*|gap|row-gap|column-gap|left|right|top|bottom)$/;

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
    if (SCALED_PROPERTY.test(property)) found.push([property, part.slice(colon + 1).trim()]);
  }
  return found;
}

describe("panel type and spacing scale", () => {
  it("test_panel_css_only_uses_scale: every font-size, margin, padding and gap is a named token or 0", () => {
    const tokens = definedTokenReferences(TOKENS_CSS);
    // SHARED_RULES_CSS ships in the panel stylesheet too, so its values are on the scale as well.
    const declarations = scaledDeclarations(SHARED_RULES_CSS + PANEL_RULES_CSS + STATUS_RULES_CSS);
    // The scan must see the rules it checks, or an empty result would pass for nothing.
    expect(declarations.length).toBeGreaterThan(20);
    const loose = new Set<string>();
    for (const [property, value] of declarations) {
      for (const part of value.split(/\s+/)) {
        // A percentage places a box (top: 50%); it is not a size, so it is not on the length scale.
        if (part !== "0" && !part.endsWith("%") && !tokens.has(part)) loose.add(`${property}: ${part}`);
      }
    }
    expect([...loose]).toEqual([]);
  });
});
