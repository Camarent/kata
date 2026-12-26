import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BLOCK_ATTR, scanBlocks } from "../src/scanner";
import { applyHighlights, clearHighlights, CLASS_KNOWN, CLASS_NEW, highlightItem, STYLE_ID } from "../src/highlight";
import type { HighlightResult } from "../src/highlight";
import type { ScanConceptItem } from "../src/coreClientTypes";

const LONG = "This paragraph has plenty of readable words in it.";
const LONG2 = "The second section also carries enough words to pass.";
const TOPIC = { id: 1, category: "ts", label: "Generics" };

/** Every sheet the fake CSSStyleSheet constructor made, in order. */
const madeSheets: FakeSheet[] = [];

/** Stands in for CSSStyleSheet: jsdom refuses to adopt a sheet built by the global constructor. */
class FakeSheet {
  css = "";
  constructor() {
    madeSheets.push(this);
  }
  replaceSync(text: string): void {
    this.css = text;
  }
}

/** Adopted sheets per document: the fake keeps them on Document.prototype, under the real accessor's name. */
const adoptedByDoc = new WeakMap<object, FakeSheet[]>();

/** Installs the adoption fake; returns the restore function that puts the real browser API back. */
function installAdoptionFake(): () => void {
  const original = Object.getOwnPropertyDescriptor(Document.prototype, "adoptedStyleSheets");
  Object.defineProperty(Document.prototype, "adoptedStyleSheets", {
    configurable: true,
    get(this: object): FakeSheet[] {
      return adoptedByDoc.get(this) ?? [];
    },
    set(this: object, value: FakeSheet[]): void {
      adoptedByDoc.set(this, value);
    },
  });
  vi.stubGlobal("CSSStyleSheet", FakeSheet);
  return () => {
    if (original) Object.defineProperty(Document.prototype, "adoptedStyleSheets", original);
    else Reflect.deleteProperty(Document.prototype, "adoptedStyleSheets");
    vi.unstubAllGlobals();
  };
}

let restoreBrowser: () => void = () => undefined;

beforeEach(() => {
  madeSheets.length = 0;
  restoreBrowser = installAdoptionFake();
});

afterEach(() => {
  restoreBrowser();
});

function docOf(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}

/** Page with two scanned blocks; the scanner sets data-kata-block on each. */
function pageWithBlocks(): Document {
  const doc = docOf(`<h2>Alpha</h2><p>${LONG}</p><h2>Beta</h2><p>${LONG2}</p>`);
  scanBlocks(doc);
  return doc;
}

/** Id of the nth scanned block element of the document (block ids are content hashes). */
function nthId(doc: Document, n: number): string {
  const el = doc.querySelectorAll(`[${BLOCK_ATTR}]`)[n];
  const id = el?.getAttribute(BLOCK_ATTR);
  if (!el || id === null) throw new Error(`no block ${n}`);
  return id;
}

function blockEl(doc: Document, id: string): Element {
  const el = doc.querySelector(`[data-kata-block="${id}"]`);
  if (!el) throw new Error(`no block ${id}`);
  return el;
}

describe("applyHighlights", () => {
  it("adds kata-known or kata-new by the known flag", () => {
    const doc = pageWithBlocks();
    const results: HighlightResult[] = [
      { blockId: nthId(doc, 0), topic: TOPIC, known: true },
      { blockId: nthId(doc, 1), topic: TOPIC, known: false },
    ];
    applyHighlights(doc, results);
    expect(blockEl(doc, nthId(doc, 0)).classList.contains(CLASS_KNOWN)).toBe(true);
    expect(blockEl(doc, nthId(doc, 0)).classList.contains(CLASS_NEW)).toBe(false);
    expect(blockEl(doc, nthId(doc, 1)).classList.contains(CLASS_NEW)).toBe(true);
    expect(blockEl(doc, nthId(doc, 1)).classList.contains(CLASS_KNOWN)).toBe(false);
  });

  it("leaves a block with a null topic untouched", () => {
    const doc = pageWithBlocks();
    const before = blockEl(doc, nthId(doc, 0)).outerHTML;
    applyHighlights(doc, [{ blockId: nthId(doc, 0), topic: null, known: null }]);
    expect(blockEl(doc, nthId(doc, 0)).outerHTML).toBe(before);
  });

  it("never alters text content", () => {
    const doc = pageWithBlocks();
    const text = doc.body.textContent;
    applyHighlights(doc, [
      { blockId: nthId(doc, 0), topic: TOPIC, known: true },
      { blockId: nthId(doc, 1), topic: TOPIC, known: false },
    ]);
    expect(doc.body.textContent).toBe(text);
  });

  it("adopts one sheet with both class rules, adds no style element, and adopts once when applied twice", () => {
    const doc = pageWithBlocks();
    const results: HighlightResult[] = [{ blockId: nthId(doc, 0), topic: TOPIC, known: true }];
    applyHighlights(doc, results);
    applyHighlights(doc, results);
    expect(doc.getElementById(STYLE_ID)).toBeNull();
    expect(madeSheets).toHaveLength(1);
    expect(madeSheets[0]?.css).toContain(`.${CLASS_KNOWN}`);
    expect(madeSheets[0]?.css).toContain(`.${CLASS_NEW}`);
    expect(doc.adoptedStyleSheets).toEqual(madeSheets);
    expect(blockEl(doc, nthId(doc, 0)).classList.contains(CLASS_KNOWN)).toBe(true);
  });

  it("clearHighlights removes the adopted sheet", () => {
    const doc = pageWithBlocks();
    applyHighlights(doc, [{ blockId: nthId(doc, 0), topic: TOPIC, known: true }]);
    clearHighlights(doc);
    expect(doc.adoptedStyleSheets).toEqual([]);
  });

  it("switches the class when a block's known flag changes", () => {
    const doc = pageWithBlocks();
    applyHighlights(doc, [{ blockId: nthId(doc, 0), topic: TOPIC, known: false }]);
    applyHighlights(doc, [{ blockId: nthId(doc, 0), topic: TOPIC, known: true }]);
    expect(blockEl(doc, nthId(doc, 0)).classList.contains(CLASS_KNOWN)).toBe(true);
    expect(blockEl(doc, nthId(doc, 0)).classList.contains(CLASS_NEW)).toBe(false);
  });
});

function concept(word: string, conceptId: number | null): ScanConceptItem {
  return { word, conceptId, label: word, definition: "", state: "new", candidates: [] };
}

describe("concept word spans", () => {
  it("wraps every occurrence of a concept word in a .hl span with its concept id", () => {
    const doc = docOf(`<p>${LONG} Generics help. Then generics again, Generics!</p>`);
    scanBlocks(doc);
    const text = doc.body.textContent;
    applyHighlights(doc, [
      { blockId: nthId(doc, 0), topic: TOPIC, known: false, concepts: [concept("Generics", 7)] },
    ]);
    const spans = blockEl(doc, nthId(doc, 0)).querySelectorAll<HTMLElement>("span.hl");
    // Matching ignores case: "generics" in the middle is marked too.
    expect(spans).toHaveLength(3);
    expect(spans[0].textContent).toBe("Generics");
    expect(spans[0].getAttribute("data-kata-concept")).toBe("7");
    expect(highlightItem(spans[0])?.word).toBe("Generics");
    expect(doc.body.textContent).toBe(text);
  });

  it("wraps a word that occurs twice in one block", () => {
    const doc = docOf(`<p>${LONG} ${LONG}</p>`);
    scanBlocks(doc);
    applyHighlights(doc, [
      { blockId: nthId(doc, 0), topic: TOPIC, known: true, concepts: [concept("words", 3)] },
    ]);
    expect(blockEl(doc, nthId(doc, 0)).querySelectorAll("span.hl")).toHaveLength(2);
  });

  it("adds no span for a concept word absent from the block", () => {
    const doc = pageWithBlocks();
    const before = blockEl(doc, nthId(doc, 0)).innerHTML;
    applyHighlights(doc, [
      { blockId: nthId(doc, 0), topic: TOPIC, known: true, concepts: [concept("Quantum", 9)] },
    ]);
    expect(blockEl(doc, nthId(doc, 0)).querySelectorAll("span.hl")).toHaveLength(0);
    expect(blockEl(doc, nthId(doc, 0)).innerHTML).toBe(before);
  });

  it("does not wrap a word inside another word", () => {
    const doc = docOf(`<p>${LONG} Generics and Genericsx here</p>`);
    scanBlocks(doc);
    applyHighlights(doc, [
      { blockId: nthId(doc, 0), topic: TOPIC, known: true, concepts: [concept("Generics", 1)] },
    ]);
    expect(blockEl(doc, nthId(doc, 0)).querySelectorAll("span.hl")).toHaveLength(1);
  });

  it("wraps a concept word inside a link and keeps the link", () => {
    const doc = docOf(`<p>${LONG} <a href="#x">Generics</a></p>`);
    scanBlocks(doc);
    applyHighlights(doc, [
      { blockId: nthId(doc, 0), topic: TOPIC, known: true, concepts: [concept("Generics", 2)] },
    ]);
    const links = blockEl(doc, nthId(doc, 0)).querySelectorAll("a");
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe("#x");
    const spans = links[0].querySelectorAll("span.hl");
    expect(spans).toHaveLength(1);
    expect(spans[0].textContent).toBe("Generics");
  });

  it("applies a result for a non-first chunk of a split group instead of dropping it", () => {
    const parts = [
      "aaaa bbbb cccc dddd eeee ffff gggg hhhh iiii jjjj kkkk",
      "llll mmmm nnnn oooo pppp qqqq rrrr ssss tttt uuuu vvvv",
      "wwww xxxx yyyy zzzz aaaa bbbb cccc dddd eeee ffff gggg",
    ];
    const doc = docOf(`<h2>Big section</h2>${parts.map((p) => `<p>${p}</p>`).join("")}`);
    const blocks = scanBlocks(doc, { chunkChars: 120 });
    expect(blocks.length).toBeGreaterThan(1);
    const last = blocks[blocks.length - 1];
    applyHighlights(doc, [{ blockId: last.id, topic: TOPIC, known: true, concepts: [concept("section", 5)] }]);
    const el = doc.querySelector<HTMLElement>(`[${BLOCK_ATTR}]`);
    expect(el?.classList.contains(CLASS_KNOWN)).toBe(true);
    expect(el?.querySelectorAll("span.hl")).toHaveLength(1);
  });

  it("keeps the span.hl of both the first and the last chunk of a split group", () => {
    // One element carrying two chunk ids, as a split group leaves it: both results land on it.
    const doc = docOf(`<p ${BLOCK_ATTR}="b0 b1">${LONG} aaaa bbbb ${LONG2} wwww xxxx</p>`);
    applyHighlights(doc, [
      { blockId: "b0", topic: TOPIC, known: false, concepts: [concept("aaaa", 1)] },
      { blockId: "b1", topic: TOPIC, known: true, concepts: [concept("wwww", 2)] },
    ]);
    const el = doc.querySelector<HTMLElement>(`[${BLOCK_ATTR}]`);
    expect(el?.classList.contains(CLASS_KNOWN)).toBe(true);
    expect(el?.classList.contains(CLASS_NEW)).toBe(false);
    const words = Array.from(el?.querySelectorAll("span.hl") ?? [], (s) => s.textContent);
    expect(words).toContain("aaaa");
    expect(words).toContain("wwww");
  });

  it("leaves a page's own span.hl untouched through apply and clear", () => {
    const doc = docOf(`<p>${LONG} <span class="hl">x</span> Generics</p>`);
    scanBlocks(doc);
    const original = doc.body.innerHTML;
    applyHighlights(doc, [
      { blockId: nthId(doc, 0), topic: TOPIC, known: true, concepts: [concept("Generics", 1)] },
    ]);
    expect(doc.querySelectorAll("span.hl")).toHaveLength(2);
    clearHighlights(doc);
    expect(doc.body.innerHTML).toBe(original);
  });

  it("clear after apply removes every word span and restores the markup", () => {
    const doc = docOf(`<p>${LONG} Generics and <a href="#x">Generics</a> again</p>`);
    scanBlocks(doc);
    const original = doc.body.innerHTML;
    applyHighlights(doc, [
      { blockId: nthId(doc, 0), topic: TOPIC, known: false, concepts: [concept("Generics", 1)] },
    ]);
    expect(doc.querySelectorAll("span.hl")).toHaveLength(2);
    clearHighlights(doc);
    expect(doc.querySelectorAll("span.hl")).toHaveLength(0);
    expect(doc.body.innerHTML).toBe(original);
  });
});

describe("concept words in body text", () => {
  it("marks a body paragraph word, and the heading only when no body element has the word", () => {
    const withBody = docOf(`<h2>Generics</h2><p>${LONG} Generics here.</p>`);
    scanBlocks(withBody);
    applyHighlights(withBody, [{ blockId: nthId(withBody, 0), topic: TOPIC, known: false, concepts: [concept("Generics", 7)] }]);
    expect(withBody.querySelector("h2 span.hl")).toBeNull();
    expect(withBody.querySelectorAll("p span.hl")).toHaveLength(1);

    const headingOnly = docOf(`<h2>Generics</h2><p>${LONG}</p>`);
    scanBlocks(headingOnly);
    applyHighlights(headingOnly, [{ blockId: nthId(headingOnly, 0), topic: TOPIC, known: false, concepts: [concept("Generics", 7)] }]);
    expect(headingOnly.querySelector("h2 span.hl")?.textContent).toBe("Generics");
  });

  it("marks a concept once per section, in its first body element", () => {
    const doc = docOf(`<h2>T</h2><p>${LONG} Generics.</p><p>${LONG2} Generics.</p>`);
    scanBlocks(doc);
    applyHighlights(doc, [{ blockId: nthId(doc, 0), topic: TOPIC, known: false, concepts: [concept("Generics", 7)] }]);
    const spans = doc.querySelectorAll("span.hl");
    expect(spans).toHaveLength(1);
    expect(doc.querySelectorAll("p")[0].querySelector("span.hl")).not.toBeNull();
  });

  it("marks a word in a body paragraph of a split section, from the result of any chunk", () => {
    const parts = [
      "aaaa bbbb cccc dddd eeee ffff gggg hhhh iiii jjjj kkkk",
      "llll mmmm nnnn oooo pppp qqqq rrrr ssss tttt uuuu vvvv",
      "wwww xxxx yyyy zzzz aaaa bbbb cccc dddd eeee ffff gggg",
    ];
    const doc = docOf(`<h2>Big section</h2>${parts.map((p) => `<p>${p}</p>`).join("")}`);
    const blocks = scanBlocks(doc, { chunkChars: 120 });
    expect(blocks.length).toBeGreaterThan(1);
    const last = blocks[blocks.length - 1];
    applyHighlights(doc, [{ blockId: last.id, topic: TOPIC, known: true, concepts: [concept("llll", 9)] }]);
    expect(doc.querySelectorAll("p")[1].querySelectorAll("span.hl")).toHaveLength(1);
  });

  it("matches ignoring case and keeps the page spelling", () => {
    const doc = docOf(`<p>${LONG} generics</p>`);
    scanBlocks(doc);
    const text = doc.body.textContent;
    applyHighlights(doc, [{ blockId: nthId(doc, 0), topic: TOPIC, known: false, concepts: [concept("Generics", 7)] }]);
    expect(doc.querySelector("span.hl")?.textContent).toBe("generics");
    expect(doc.body.textContent).toBe(text);
  });

  it("matches a long s in the page to the concept word with a plain s", () => {
    const doc = docOf(`<p>${LONG} faſt</p>`);
    scanBlocks(doc);
    applyHighlights(doc, [{ blockId: nthId(doc, 0), topic: TOPIC, known: false, concepts: [concept("fast", 9)] }]);
    expect(doc.querySelector("span.hl")?.textContent).toBe("faſt");
  });

  it("gives one span per text piece when a term is split by a link, all with the same item", () => {
    const doc = docOf(`<p>${LONG} Quad<a href="#">ratic</a> now.</p>`);
    scanBlocks(doc);
    applyHighlights(doc, [{ blockId: nthId(doc, 0), topic: TOPIC, known: false, concepts: [concept("Quadratic", 4)] }]);
    const spans = Array.from(doc.querySelectorAll<HTMLElement>("span.hl"));
    expect(spans.map((span) => span.textContent)).toEqual(["Quad", "ratic"]);
    expect(highlightItem(spans[0])).toBe(highlightItem(spans[1]));
  });

  it("does not match text inside a skipped element", () => {
    const doc = docOf(`<p>${LONG} Generics<sup>Generics</sup></p>`);
    scanBlocks(doc);
    const text = doc.body.textContent;
    applyHighlights(doc, [{ blockId: nthId(doc, 0), topic: TOPIC, known: false, concepts: [concept("Generics", 7)] }]);
    expect(doc.querySelectorAll("span.hl")).toHaveLength(1);
    expect(doc.querySelector("sup span.hl")).toBeNull();
    expect(doc.body.textContent).toBe(text);
  });
});

describe("word span state", () => {
  it("gives each word span the review state of its concept in data-state", () => {
    const doc = docOf(`<p>${LONG} Generics and Closures here.</p>`);
    scanBlocks(doc);
    const learning: ScanConceptItem = { ...concept("Generics", 7), state: "learning" };
    const known: ScanConceptItem = { ...concept("Closures", 8), state: "known" };
    applyHighlights(doc, [{ blockId: nthId(doc, 0), topic: TOPIC, known: false, concepts: [learning, known] }]);
    const states = [...blockEl(doc, nthId(doc, 0)).querySelectorAll<HTMLElement>("span.hl")].map((span) =>
      span.getAttribute("data-state"),
    );
    expect(states).toEqual(["learning", "known"]);
  });

  it("styles the word spans per state with translucent backgrounds and inherited text colour", () => {
    const doc = docOf(`<p>${LONG}</p>`);
    scanBlocks(doc);
    applyHighlights(doc, [{ blockId: nthId(doc, 0), topic: TOPIC, known: false, concepts: [] }]);
    const css = madeSheets[0]?.css ?? "";
    expect(css).toContain(".hl { color: inherit; }");
    expect(css).toContain('.hl[data-state="known"] { background-color: rgba(46, 160, 67, 0.28); }');
    expect(css).toContain('.hl[data-state="learning"] { background-color: rgba(210, 153, 34, 0.32); }');
    expect(css).toContain('.hl[data-state="new"] { background-color: rgba(128, 128, 128, 0.24); }');
  });
});

describe("clearHighlights", () => {
  it("restores the DOM innerHTML exactly", () => {
    const doc = pageWithBlocks();
    const original = doc.body.innerHTML;
    const headOriginal = doc.head.innerHTML;
    applyHighlights(doc, [
      { blockId: nthId(doc, 0), topic: TOPIC, known: true },
      { blockId: nthId(doc, 1), topic: TOPIC, known: false },
    ]);
    expect(doc.body.innerHTML).not.toBe(original);
    clearHighlights(doc);
    expect(doc.body.innerHTML).toBe(original);
    expect(doc.head.innerHTML).toBe(headOriginal);
  });

  it("keeps classes that were on the element before highlighting", () => {
    const doc = docOf(`<h2 class="intro">Alpha</h2><p>${LONG}</p>`);
    scanBlocks(doc);
    applyHighlights(doc, [{ blockId: nthId(doc, 0), topic: TOPIC, known: true }]);
    clearHighlights(doc);
    expect(blockEl(doc, nthId(doc, 0)).getAttribute("class")).toBe("intro");
  });
});

describe("applyHighlights without adoptable stylesheets", () => {
  beforeEach(() => {
    vi.stubGlobal("CSSStyleSheet", undefined);
  });

  it("injects one style tag when applied twice", () => {
    const doc = pageWithBlocks();
    const results: HighlightResult[] = [{ blockId: nthId(doc, 0), topic: TOPIC, known: true }];
    applyHighlights(doc, results);
    applyHighlights(doc, results);
    expect(doc.querySelectorAll(`style#${STYLE_ID}`)).toHaveLength(1);
    expect(madeSheets).toHaveLength(0);
    expect(blockEl(doc, nthId(doc, 0)).classList.contains(CLASS_KNOWN)).toBe(true);
  });

  it("clearHighlights removes the style tag", () => {
    const doc = pageWithBlocks();
    applyHighlights(doc, [{ blockId: nthId(doc, 0), topic: TOPIC, known: true }]);
    clearHighlights(doc);
    expect(doc.getElementById(STYLE_ID)).toBeNull();
  });
});
