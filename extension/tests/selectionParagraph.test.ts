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

  // Each case puts a marker inside the selected block and checks that the reader's word is there and the marker is not.
  it.each([
    ["a script", '<div id="para">Shown words <script>SECRET_SCRIPT</script>after</div>', "SECRET_SCRIPT"],
    ["a style", '<div id="para">Shown words <style style="display:block">SECRET_STYLE</style>after</div>', "SECRET_STYLE"],
    ["a noscript", '<div id="para">Shown words <noscript>SECRET_NOSCRIPT</noscript>after</div>', "SECRET_NOSCRIPT"],
    ["a template", '<div id="para">Shown words <template>SECRET_TEMPLATE</template>after</div>', "SECRET_TEMPLATE"],
    ["a textarea default", '<div id="para">Shown words <textarea>SECRET_TEXTAREA</textarea>after</div>', "SECRET_TEXTAREA"],
    ["a select option", '<div id="para">Shown words <select><option>SECRET_OPTION</option></select>after</div>', "SECRET_OPTION"],
    ["an svg style", '<div id="para">Shown words <svg><style>SECRET_SVG_STYLE</style></svg>after</div>', "SECRET_SVG_STYLE"],
    ["an svg script", '<div id="para">Shown words <svg><script>SECRET_SVG_SCRIPT</script></svg>after</div>', "SECRET_SVG_SCRIPT"],
    ["a hidden attribute", '<div id="para">Shown words <span hidden style="display:block">SECRET_HIDDEN</span>after</div>', "SECRET_HIDDEN"],
    ["display none", '<div id="para">Shown words <span style="display:none">SECRET_DISPLAY</span>after</div>', "SECRET_DISPLAY"],
    ["visibility hidden", '<div id="para">Shown words <span style="visibility:hidden">SECRET_VISIBILITY</span>after</div>', "SECRET_VISIBILITY"],
    ["a closed details body", '<div id="para">Shown words <details><summary>Summary</summary>SECRET_DETAILS</details></div>', "SECRET_DETAILS"],
  ])("leaves %s out of the paragraph", (_label, html, marker) => {
    setBody(html);
    selectNode("para");
    const text = selectionParagraph(document);
    expect(text).not.toContain(marker);
    expect(text).toContain("Shown");
  });

  it("keeps the summary of a closed details in the paragraph", () => {
    setBody('<div id="para">Shown words <details><summary>Summary words</summary>SECRET_DETAILS</details></div>');
    selectNode("para");
    expect(selectionParagraph(document)).toContain("Summary words");
  });

  it("keeps the selection in the window when a skipped element before it is longer than the maximum", () => {
    const skipped = "s".repeat(5000);
    const picked = "PICKED words";
    const tail = "z".repeat(3000);
    setBody(`<p id="long"><script>${skipped}</script>Head ${picked} ${tail}</p>`);
    // Select only the picked words, in the text node after the script: offsets must skip the script's 5000 characters.
    const textNode = document.getElementById("long")?.lastChild;
    if (textNode === undefined || textNode === null) throw new Error("no text");
    const range = document.createRange();
    range.setStart(textNode, "Head ".length);
    range.setEnd(textNode, "Head ".length + picked.length);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const text = selectionParagraph(document);
    expect(text.length).toBe(PARAGRAPH_MAX_CHARS);
    expect(text.includes(picked)).toBe(true);
    expect(text.includes(skipped)).toBe(false);
  });

  it("returns empty when the selection lies wholly inside skipped content", () => {
    setBody('<p id="para">Shown words <script id="hidden">var secret = 1;</script> after</p>');
    selectNode("hidden");
    expect(selectionParagraph(document)).toBe("");
  });
});
