// @ts-nocheck
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BLOCK_ATTR, CHUNK_CHARS, DEFAULT_MIN_CHARS, hashId, MEMBER_ATTR, scanBlocks } from "../src/scanner";

const LONG = "This paragraph has plenty of readable words in it.";
const LONG2 = "The second section also carries enough words to pass.";

function docOf(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}

function fixtureDoc(name: string): Document {
  return docOf(readFileSync(join(__dirname, "fixtures", name), "utf8"));
}

describe("scanBlocks member elements", () => {
  it("tags the heading and each paragraph of a section with the section's block id", () => {
    const doc = docOf(`<h2>Title</h2><p>${LONG}</p><p>${LONG2}</p>`);
    const [block] = scanBlocks(doc);
    const members = Array.from(doc.querySelectorAll<HTMLElement>(`[${MEMBER_ATTR}]`));
    expect(members.map((el) => el.localName)).toEqual(["h2", "p", "p"]);
    for (const el of members) expect(el.getAttribute(MEMBER_ATTR)).toBe(block.id);
  });

  it("tags a short neighbour merged into a block with that block's id", () => {
    const doc = docOf(`<p>${LONG}</p><p>Hi.</p>`);
    const [block] = scanBlocks(doc);
    const short = doc.querySelectorAll<HTMLElement>("p")[1];
    expect(short.getAttribute(MEMBER_ATTR)).toBe(block.id);
  });

  it("lists every chunk id on an element whose text is in more than one block", () => {
    const parts = ["aaaa bbbb cccc dddd", "eeee ffff gggg hhhh", "iiii jjjj kkkk llll"];
    const doc = docOf(`<h2>Big</h2>${parts.map((p) => `<p>${p}</p>`).join("")}`);
    const blocks = scanBlocks(doc, { chunkChars: 30 });
    expect(blocks.length).toBeGreaterThan(1);
    const heading = doc.querySelector<HTMLElement>("h2");
    expect(heading?.getAttribute(MEMBER_ATTR)).toBe(blocks[0].id);
  });

  it("drops the member ids of the previous scan on a rescan", () => {
    const doc = docOf(`<p>${LONG}</p><p>${LONG2}</p>`);
    scanBlocks(doc, { chunkChars: 30 });
    const [firstParagraph] = Array.from(doc.querySelectorAll<HTMLElement>("p"));
    firstParagraph.textContent = "";
    scanBlocks(doc);
    expect(firstParagraph.hasAttribute(MEMBER_ATTR)).toBe(false);
    const members = doc.querySelectorAll<HTMLElement>(`[${MEMBER_ATTR}]`);
    expect(members).toHaveLength(1);
    expect(members[0].textContent).toBe(LONG2);
  });

  it("keeps block ids and texts the same when member attributes are added", () => {
    const doc = docOf(`<h2>Title</h2><p>${LONG}</p>`);
    const blocks = scanBlocks(doc);
    expect(blocks.map((b) => b.text)).toEqual([`Title ${LONG}`]);
    expect(blocks[0].id).toBe(hashId(`Title ${LONG}`));
    expect(doc.querySelector(`[${BLOCK_ATTR}]`)?.getAttribute(BLOCK_ATTR)).toBe(blocks[0].id);
  });
});

describe("scanBlocks", () => {
  it("gives one block per headed section", () => {
    const blocks = scanBlocks(docOf(`<h2>Alpha</h2><p>${LONG}</p><h2>Beta</h2><p>${LONG2}</p>`));
    expect(blocks).toHaveLength(2);
    expect(blocks[0].text.startsWith("Alpha")).toBe(true);
    expect(blocks[1].text.startsWith("Beta")).toBe(true);
    expect(blocks[0].id).toBe(hashId(blocks[0].text));
    expect(blocks[1].id).toBe(hashId(blocks[1].text));
  });

  it("tags each block with the heading it sits under, none before the first heading", () => {
    const blocks = scanBlocks(docOf(`<p>${LONG}</p><h2>Alpha</h2><p>${LONG2}</p>`));
    expect(blocks).toHaveLength(2);
    expect(blocks[0].heading).toBeUndefined();
    expect(blocks[1].heading).toBe("Alpha");
  });

  it("excludes script text inside a paragraph", () => {
    const html = `<h2>Setup</h2><p>Visible words here ok<script>var secret = "hidden-token-value";</script> and more visible</p>`;
    const blocks = scanBlocks(docOf(html));
    expect(blocks).toHaveLength(1);
    expect(blocks[0].text).toContain("Visible words here ok and more visible");
    expect(blocks[0].text).not.toContain("hidden-token-value");
  });

  it("splits a page without headings on paragraphs", () => {
    const blocks = scanBlocks(docOf(`<p>${LONG}</p><p>${LONG2}</p>`));
    expect(blocks.map((b) => b.text)).toEqual([LONG, LONG2]);
  });

  it("sets data-kata-block on each block element", () => {
    const doc = docOf(`<h2>Alpha</h2><p>${LONG}</p><h2>Beta</h2><p>${LONG2}</p>`);
    const blocks = scanBlocks(doc);
    expect(doc.querySelector(`[${BLOCK_ATTR}="${blocks[0].id}"]`)).toBe(blocks[0].el);
    expect(doc.querySelectorAll(`[${BLOCK_ATTR}]`)).toHaveLength(blocks.length);
  });

  it("does not treat a heading inside nav as a block", () => {
    const html = `<nav><h2>Site menu</h2><ul><li>${LONG}</li></ul></nav><h2>Real</h2><p>${LONG2}</p>`;
    const doc = docOf(html);
    const blocks = scanBlocks(doc);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].text.startsWith("Real")).toBe(true);
    expect(doc.querySelectorAll(`[${BLOCK_ATTR}]`)).toHaveLength(1);
  });

  it("excludes hidden content", () => {
    const blocks = scanBlocks(docOf(`<h2>Open</h2><p>${LONG}</p><div hidden><p>${LONG2}</p></div>`));
    expect(blocks).toHaveLength(1);
    expect(blocks[0].text).not.toContain(LONG2);
  });

  it("uses the named default for minChars when merging", () => {
    const short = "x".repeat(DEFAULT_MIN_CHARS - 1);
    const exact = "y".repeat(DEFAULT_MIN_CHARS);
    const blocks = scanBlocks(docOf(`<p>${LONG}</p><p>${short}</p><p>${exact}</p>`), { minChars: DEFAULT_MIN_CHARS });
    expect(blocks).toHaveLength(2);
    expect(blocks[0].text).toBe(`${LONG} ${short}`);
    expect(blocks[1].text).toBe(exact);
  });

  it("drops page furniture on a wiki-like page and keeps a paragraph that links one word", () => {
    const blocks = scanBlocks(fixtureDoc("wiki-vm.html"));
    const all = blocks.map((b) => b.text).join("\n");
    expect(blocks.length).toBeGreaterThan(0);
    // decoy: a real paragraph that links one phrase stays
    expect(all).toContain("the hypervisor article");
    expect(all).toContain("create and run virtual machines on a host computer");
    // nav, footer, aside, cookie banner
    expect(all).not.toContain("Site menu");
    expect(all).not.toContain("Main page");
    expect(all).not.toContain("About this wiki");
    expect(all).not.toContain("Related tools");
    expect(all).not.toContain("cookies");
    // furniture sections by heading text
    expect(all).not.toContain("References");
    expect(all).not.toContain("See also");
    expect(all).not.toContain("Further reading");
    expect(all).not.toContain("Books");
    expect(all).not.toContain("Anderson, Virtual Machines Explained");
    expect(all).not.toContain("Smith, The virtual machine paper");
    // citation superscripts and figcaption
    expect(all).not.toContain("[1]");
    expect(all).not.toContain("[2]");
    expect(all).not.toContain("Figure 1");
    // link-only and link-list blocks
    expect(all).not.toContain("CP-40");
    expect(all).not.toContain("Emulator");
  });

  it("splits a group over the chunk size at unit boundaries and loses no text", () => {
    const parts = [
      "aaaa bbbb cccc dddd eeee ffff gggg hhhh iiii jjjj kkkk",
      "llll mmmm nnnn oooo pppp qqqq rrrr ssss tttt uuuu vvvv",
      "wwww xxxx yyyy zzzz aaaa bbbb cccc dddd eeee ffff gggg",
    ];
    const doc = docOf(`<h2>Big section</h2>${parts.map((p) => `<p>${p}</p>`).join("")}`);
    const blocks = scanBlocks(doc, { chunkChars: 120 });
    expect(blocks.length).toBeGreaterThan(1);
    expect(blocks.every((b) => b.text.length <= 120)).toBe(true);
    expect(blocks.map((b) => b.text).join(" ")).toBe(`Big section ${parts.join(" ")}`);
    expect(blocks.every((b) => b.id === hashId(b.text))).toBe(true);
  });

  it("merges a short trailing neighbour into the previous block instead of dropping it", () => {
    const blocks = scanBlocks(docOf(`<h2>Real</h2><p>${LONG}</p><h2>Tiny</h2><p>see above</p>`));
    expect(blocks).toHaveLength(1);
    expect(blocks[0].text).toContain(LONG);
    expect(blocks[0].text).toContain("Tiny see above");
  });

  it("merges a short leading neighbour into the next block", () => {
    const blocks = scanBlocks(docOf(`<h2>Note</h2><p>hi there</p><h2>Real</h2><p>${LONG}</p>`));
    expect(blocks).toHaveLength(1);
    expect(blocks[0].text).toContain("Note hi there");
    expect(blocks[0].text).toContain(LONG);
  });

  it("merges two short leading neighbours into the next block instead of dropping one", () => {
    const blocks = scanBlocks(docOf(`<h2>A</h2><p>x</p><h2>B</h2><p>y</p><h2>Real</h2><p>${LONG}</p>`));
    expect(blocks).toHaveLength(1);
    expect(blocks[0].text).toContain("A x");
    expect(blocks[0].text).toContain("B y");
    expect(blocks[0].text).toContain(LONG);
  });

  it("keeps short groups that have no long neighbour after them", () => {
    const blocks = scanBlocks(docOf(`<h2>A</h2><p>x</p><h2>B</h2><p>y</p>`));
    expect(blocks).toHaveLength(1);
    expect(blocks[0].text).toContain("A x");
    expect(blocks[0].text).toContain("B y");
  });

  it("gives identical block texts distinct ids", () => {
    const blocks = scanBlocks(docOf(`<p>${LONG}</p><p>${LONG}</p>`));
    expect(blocks).toHaveLength(2);
    expect(blocks[0].id).not.toBe(blocks[1].id);
  });

  it("ignores a cookie hint on the body element", () => {
    const doc = docOf(`<body class="has-cookie-notice"><h2>Real</h2><p>${LONG}</p></body>`);
    const blocks = scanBlocks(doc);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].text).toContain(LONG);
  });

  it("gives the same text the same id after other blocks are inserted before it", () => {
    const solo = scanBlocks(docOf(`<p>${LONG}</p>`));
    const page = scanBlocks(docOf(`<p>${LONG2}</p><p>${LONG}</p>`));
    expect(page).toHaveLength(2);
    expect(page[1].id).toBe(solo[0].id);
  });

  it("splits at the named default chunk size", () => {
    const unit = "w".repeat(CHUNK_CHARS);
    const doc = docOf(`<h2>Long</h2><p>${unit}</p><p>${unit}</p>`);
    const blocks = scanBlocks(doc);
    expect(blocks.length).toBeGreaterThan(1);
    expect(blocks.map((b) => b.text).join(" ")).toBe(`Long ${unit} ${unit}`);
  });
});
