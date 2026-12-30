import { describe, expect, it } from "vitest";
import { HEADER_CSS } from "../src/ui/panel/headerCss";

/** The declarations of the rule whose selector list matches `selector`, as one string. */
function declarationsOf(css: string, selector: RegExp): string {
  const rule = css.match(
    new RegExp(`(${selector.source})[^{]*\\{([^}]*)\\}`, "m"),
  );
  return rule?.[2] ?? "";
}

describe("HEADER_CSS", () => {
  it("keeps the header as one row that does not wrap", () => {
    const header = declarationsOf(HEADER_CSS, /\.panel-head\s*/);
    expect(header).toMatch(/flex-wrap:\s*nowrap/);
  });

  it("sets the tab labels to the xs text size token", () => {
    const tabs = declarationsOf(HEADER_CSS, /\.tabs\s*\.tab\b/);
    expect(tabs).toMatch(/font-size:\s*var\(--font-size-xs\)/);
  });

  it("sets the Settings button and the exam mode switch to the header size", () => {
    const settings = declarationsOf(
      HEADER_CSS,
      /\.panel-head\s+wa-button\.open-settings::part\(base\)/,
    );
    expect(settings).toMatch(/font-size:\s*var\(--font-size-small\)/);
    const exam = declarationsOf(
      HEADER_CSS,
      /\.panel-head\s+wa-switch\.exam-mode-switch/,
    );
    expect(exam).toMatch(/font-size:\s*var\(--font-size-small\)/);
    expect(exam).toMatch(/min-height:\s*36px/);
  });

  it("aligns the header items on the centre line, so the exam switch label sits level with the buttons", () => {
    const header = declarationsOf(HEADER_CSS, /\.panel-head\s*/);
    expect(header).toMatch(/align-items:\s*center/);
  });

  it("gives the chip, the Focus mode button and the Settings button the radius token", () => {
    const shared = declarationsOf(
      HEADER_CSS,
      /\.panel-head\s+wa-button::part\(base\)/,
    );
    expect(shared).toMatch(/border-radius:\s*var\(--radius\)/);
    const chip = declarationsOf(HEADER_CSS, /\.panel-head\s+\.connind/);
    expect(chip).toMatch(/border-radius:\s*var\(--radius\)/);
    const settings = declarationsOf(
      HEADER_CSS,
      /\.panel-head\s+wa-button\.open-settings::part\(base\)/,
    );
    expect(settings).toMatch(/border-radius:\s*var\(--radius\)/);
  });

  it("wraps the header at 360 px and below so Settings stays in the panel", () => {
    const narrow = HEADER_CSS.match(
      /@media\s*\(max-width:\s*360px\)\s*\{\s*\.panel-head\s*\{([^}]*)\}/,
    );
    expect(narrow?.[1] ?? "").toMatch(/flex-wrap:\s*wrap/);
  });

  it("gives the status chip the narrow side padding, so its text fits the header row at 390 px", () => {
    expect(HEADER_CSS).toMatch(
      /\.panel-head \.connind \{[^}]*padding-inline:\s*var\(--space-1\)/,
    );
  });

  it("gives the header row the space-1 side padding, so the status text fits beside the exam switch at 390 px", () => {
    const header = declarationsOf(HEADER_CSS, /\.panel-head\s*/);
    expect(header).toMatch(/padding-inline:\s*var\(--space-1\)/);
  });

  it("sets no fixed width above 360 px, so the header row fits the narrow panel", () => {
    const fixed = [...HEADER_CSS.matchAll(/(?<![-\w])width:\s*(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]));
    expect(fixed.filter((px) => px > 360)).toEqual([]);
  });

  it("uses no hex colour", () => {
    expect(HEADER_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("sets no px font-size, so every size is a type token", () => {
    expect(HEADER_CSS).not.toMatch(/font-size:\s*\d+(\.\d+)?px/);
  });
});
