import { describe, expect, it } from "vitest";
import { CARD_RULES_CSS } from "../src/ui/cardCss";
import { JokeCloud } from "../src/ui/card/jokeCloud";
import { h, renderCard } from "./helpers/preact";

/** Reads the declaration value of `property` inside the rule whose selector text is `selector`. */
function declOf(
  css: string,
  selector: string,
  property: string,
): string | undefined {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rule = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  if (!rule) return undefined;
  const decl = new RegExp(`${property}\\s*:\\s*([^;]+);`).exec(rule[1]);
  return decl ? decl[1].trim() : undefined;
}

describe("joke cloud card", () => {
  it("has a margin rule that opens a gap between the scan card and the joke card", () => {
    const margin = declOf(
      CARD_RULES_CSS,
      ".kata-float > .joke-cloud",
      "margin-top",
    );
    expect(margin).toBeDefined();
    expect(margin).not.toBe("0");
  });

  it("sets the joke text at the card text size or larger", () => {
    const size = declOf(CARD_RULES_CSS, ".joke-cloud .joke", "font-size");
    expect(size).toBe("var(--font-size)");
  });

  it("puts the close button in the header row beside the joke text", () => {
    const card = renderCard(h(JokeCloud, { text: "ha", onClose: () => {} }));
    const header = card.querySelector("header.joke-head");
    expect(header).not.toBeNull();
    const joke = header?.querySelector("p.joke");
    const close = header?.querySelector("button.x");
    expect(joke?.textContent).toBe("ha");
    expect(close).not.toBeNull();
    expect(close?.parentElement).toBe(header);
    expect(close?.previousElementSibling).toBe(joke);
  });
});
