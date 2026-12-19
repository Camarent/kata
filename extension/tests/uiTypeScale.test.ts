import { describe, expect, it } from "vitest";
import { CARD_RULES_CSS } from "../src/ui/cardCss";
import { PANEL_RULES_CSS } from "../src/ui/panelCss";
import { TOKENS_CSS } from "../src/ui/tokens";

/** Reads `--name: value;` declarations from TOKENS_CSS; the first declaration of a name wins (light :root). */
function declaredTokens(css: string): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const match of css.matchAll(/--([\w-]+):\s*([^;}]+);/g)) {
    const name = match[1] ?? "";
    if (!tokens.has(name)) tokens.set(name, (match[2] ?? "").trim());
  }
  return tokens;
}

/** Resolves var(--name) references until a plain value is left. */
function resolveToken(tokens: Map<string, string>, name: string): string {
  const value = tokens.get(name);
  if (value === undefined) throw new Error(`token --${name} is not defined in TOKENS_CSS`);
  return value.replace(/var\(--([\w-]+)\)/g, (_, inner: string) => resolveToken(tokens, inner));
}

function pixels(tokens: Map<string, string>, name: string): number {
  const value = resolveToken(tokens, name);
  const match = /^(\d+(?:\.\d+)?)px$/.exec(value);
  if (match === null) throw new Error(`token --${name} is ${value}, expected a px size`);
  return Number(match[1]);
}

const TOKENS = declaredTokens(TOKENS_CSS);
const LEVELS = ["title", "item", "small", "caption"] as const;

describe("type scale tokens", () => {
  it("defines size, weight and line-height for every level", () => {
    for (const level of LEVELS) {
      expect(TOKENS.has(`type-${level}-size`)).toBe(true);
      expect(TOKENS.has(`type-${level}-weight`)).toBe(true);
      expect(TOKENS.has(`type-${level}-line`)).toBe(true);
    }
  });

  it("keeps the title size at or above the item size", () => {
    expect(pixels(TOKENS, "type-title-size")).toBeGreaterThanOrEqual(pixels(TOKENS, "type-item-size"));
  });

  it("keeps the item size at or above the small and caption sizes", () => {
    expect(pixels(TOKENS, "type-item-size")).toBeGreaterThanOrEqual(pixels(TOKENS, "type-small-size"));
    expect(pixels(TOKENS, "type-small-size")).toBeGreaterThanOrEqual(pixels(TOKENS, "type-caption-size"));
  });
});

describe("panel and card stylesheets use tokens for font sizes", () => {
  it.each([
    ["panelCss", PANEL_RULES_CSS],
    ["cardCss", CARD_RULES_CSS],
  ])("%s holds no literal px font-size", (_, css) => {
    expect(css.match(/font-size:\s*\d+(?:\.\d+)?px/g)).toBeNull();
  });
});
