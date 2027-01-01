import { afterEach, describe, expect, it } from "vitest";
import { PARAGRAPH_MAX_CHARS, selectionParagraph } from "../src/selectionParagraph";

/** Builds the page body from the given html and removes it again after each test. */
function setBody(html: string): void {
  document.body.innerHTML = html;
}

/** Selects the text of the node with the given id, all of it, as a reader does with the mouse. */
function selectNode(id: string): void {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`no node ${id}`);
  const range = document.createRange();
  range.selectNodeContents(node);
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

afterEach(() => {
  document.getSelection()?.removeAllRanges();
  document.body.innerHTML = "";
});

describe("selectionParagraph", () => {
  it("returns empty when there is no selection", () => {
    setBody("<p>Some text here.</p>");
    expect(selectionParagraph(document)).toBe("");
  });

  it("returns the text of the paragraph that holds the selection, not the whole body", () => {
    setBody('<p>First paragraph.</p><p id="mid">Middle paragraph words.</p><p>Last paragraph.</p>');
    selectNode("mid");
    expect(selectionParagraph(document)).toBe("Middle paragraph words.");
  });

  it("returns the text of the list item that holds the selection", () => {
    setBody('<ul><li>Apple</li><li id="item">Banana split</li></ul>');
    selectNode("item");
    expect(selectionParagraph(document)).toBe("Banana split");
  });

  it("returns the text of the table cell that holds the selection", () => {
    setBody('<table><tr><td>Left</td><td id="cell">Right cell text</td></tr></table>');
    selectNode("cell");
    expect(selectionParagraph(document)).toBe("Right cell text");
  });

  it("collapses whitespace in the paragraph text", () => {
    setBody('<p id="spaced">  Many\n   spaces \t here.  </p>');
    selectNode("spaced");
    expect(selectionParagraph(document)).toBe("Many spaces here.");
  });

  it("cuts a long paragraph to a window of at most the maximum that holds the selection", () => {
    const head = "a".repeat(3000);
    const picked = "PICKED words";
    const tail = "z".repeat(3000);
    setBody(`<p id="long">${head} ${picked} ${tail}</p>`);
    selectNode("long");
    const text = selectionParagraph(document);
    // The whole paragraph is selected here; the window holds the start of the selection.
    expect(text.length).toBe(PARAGRAPH_MAX_CHARS);
    expect(text.startsWith("a")).toBe(true);
  });

  it("keeps a selection inside a long paragraph in the window", () => {
    const head = "a".repeat(3000);
    const picked = "PICKED words";
    const tail = "z".repeat(3000);
    setBody(`<p id="long">${head}${picked}${tail}</p>`);
    const node = document.getElementById("long");
    const textNode = node?.firstChild;
    if (textNode === undefined || textNode === null) throw new Error("no text");
    const range = document.createRange();
    const start = head.length;
    range.setStart(textNode, start);
    range.setEnd(textNode, start + picked.length);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const text = selectionParagraph(document);
    expect(text.length).toBe(PARAGRAPH_MAX_CHARS);
    expect(text.includes(picked)).toBe(true);
  });

  it("returns empty while the focus is in an input field", () => {
    setBody('<p id="para">Paragraph text.</p><input id="field" type="text" value="typed" />');
    // Focus first, then select: the selection stays in the paragraph while the field has the focus.
    document.getElementById("field")?.focus();
    selectNode("para");
    expect(document.activeElement?.id).toBe("field");
    expect(selectionParagraph(document)).toBe("");
  });

  it("returns empty while the focus is in a textarea", () => {
    setBody('<p id="para">Paragraph text.</p><textarea id="field">typed</textarea>');
    // Focus first, then select: the selection stays in the paragraph while the field has the focus.
    document.getElementById("field")?.focus();
    selectNode("para");
    expect(document.activeElement?.id).toBe("field");
    expect(selectionParagraph(document)).toBe("");
  });

  it("returns empty while the focus is in a password field", () => {
    setBody('<p id="para">Paragraph text.</p><input id="field" type="password" value="secret" />');
    // Focus first, then select: the selection stays in the paragraph while the field has the focus.
    document.getElementById("field")?.focus();
    selectNode("para");
    expect(document.activeElement?.id).toBe("field");
    expect(selectionParagraph(document)).toBe("");
  });

  it("does not cut a surrogate pair at the window edge", () => {
    // The emoji is a surrogate pair that straddles the cut at PARAGRAPH_MAX_CHARS; the window stops before it.
    setBody(`<p id="emoji">${"a".repeat(PARAGRAPH_MAX_CHARS - 1)}\u{1F600}${"b".repeat(100)}</p>`);
    selectNode("emoji");
    const text = selectionParagraph(document);
    expect(text).toBe("a".repeat(PARAGRAPH_MAX_CHARS - 1));
  });

  it("returns empty for a selection across two blocks directly under body, not head or script text", () => {
    setBody('<p id="first">First block.</p><script>var hidden = 1;</script><p id="second">Second block.</p>');
    const range = document.createRange();
    range.setStart(document.getElementById("first")?.firstChild ?? document.body, 0);
    range.setEnd(document.getElementById("second")?.firstChild ?? document.body, 6);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    expect(selectionParagraph(document)).toBe("");
  });
});
