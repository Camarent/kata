import { describe, expect, it } from "vitest";
import { ConceptTooltip, type ConceptTooltipProps } from "../src/ui/conceptTooltip";
import { mountPreact } from "../src/ui/jsx/mount";

function tooltip(over: Partial<ConceptTooltipProps> = {}): HTMLElement {
  return mountPreact(ConceptTooltip, { explanation: "a handshake step", sources: [], ...over });
}

function refTexts(root: HTMLElement): string[] {
  return [...root.querySelectorAll("ul.concept-tooltip-refs li")].map((li) => li.textContent ?? "");
}

describe("ConceptTooltip references", () => {
  it("shows only the last segment of a path with directories", () => {
    const root = tooltip({ sources: ["/home/user/notes/tcp.md"] });
    expect(refTexts(root)).toEqual(["tcp.md"]);
  });

  it("shows a windows path as its file name", () => {
    const root = tooltip({ sources: ["C:\\docs\\tcp.md"] });
    expect(refTexts(root)).toEqual(["tcp.md"]);
  });

  it("keeps a URL whole", () => {
    const url = "https://example.org/rfc/793?section=3";
    const root = tooltip({ sources: [url] });
    expect(refTexts(root)).toEqual([url]);
  });

  it("drops an empty source, so no empty item renders", () => {
    const root = tooltip({ sources: ["", "/home/user/notes/tcp.md"] });
    expect(refTexts(root)).toEqual(["tcp.md"]);
  });

  it("shows no references line when every source is empty", () => {
    const root = tooltip({ sources: [""] });
    expect(root.querySelector(".concept-tooltip-refs")).toBeNull();
  });

  it("shows no references line when there are no sources", () => {
    const root = tooltip({ sources: [] });
    expect(root.querySelector(".concept-tooltip-refs")).toBeNull();
    expect(root.querySelector(".concept-tooltip-text")?.textContent).toBe("a handshake step");
  });

  it("shows the explanation as text, never as markup", () => {
    const root = tooltip({ explanation: "<img src=x onerror=alert(1)>" });
    const text = root.querySelector(".concept-tooltip-text");
    expect(text?.textContent).toBe("<img src=x onerror=alert(1)>");
    expect(text?.querySelector("img")).toBeNull();
  });
});
