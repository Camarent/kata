/**
 * The paragraph of the current text selection, sent with a typed assistant turn: the visible text of the nearest block
 * element that holds the selection, whitespace collapsed, cut to a window of at most PARAGRAPH_MAX_CHARS that
 * holds the selection. Empty when there is no selection, or when the focus is in an input, textarea or password
 * field (the text typed there is not page text).
 */

/** The longest paragraph a turn carries, in characters. */
export const PARAGRAPH_MAX_CHARS = 2000;

/** Block elements: the nearest one of these that holds the selection is its paragraph. */
const BLOCK_SELECTOR =
  "p, li, td, th, div, blockquote, pre, h1, h2, h3, h4, h5, h6, dd, dt, figcaption, caption, section, article";
/**
 * Elements whose text the reader never sees as page text; matched by localName, so svg style and script count too.
 * template is a guard only: its content lives in `.content`, outside the child tree the walk visits, so the walk never
 * reaches it.
 */
const SKIPPED_ELEMENTS = new Set(["script", "style", "noscript", "template", "textarea", "select"]);
/** Private-use characters that mark the selection edges through whitespace collapsing; page text does not hold them. */
const START_MARK = "\uE000";
const END_MARK = "\uE001";

/** The paragraph of the selection in `doc`, read at the time of the call. */
export function selectionParagraph(doc: Document): string {
  const active = doc.activeElement;
  if (active !== null && (active.tagName === "INPUT" || active.tagName === "TEXTAREA")) return "";
  const selection = doc.getSelection();
  if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) return "";
  const range = selection.getRangeAt(0);
  if (range.toString().trim() === "") return "";
  const holder = range.commonAncestorContainer;
  const element = holder.nodeType === Node.ELEMENT_NODE ? (holder as Element) : holder.parentElement;
  if (element === null) return "";
  // A selection that no block holds (text or two blocks directly under body) has no paragraph: empty, not the page.
  const block = element.closest(BLOCK_SELECTOR);
  if (block === null) return "";
  const visible = visibleTextNodes(doc, block);
  const raw = visible.map((text) => text.data).join("");
  const from = block.contains(range.startContainer)
    ? offsetInVisible(doc, visible, range.startContainer, range.startOffset)
    : 0;
  const to = block.contains(range.endContainer)
    ? offsetInVisible(doc, visible, range.endContainer, range.endOffset)
    : raw.length;
  if (to <= from) return "";
  const marked = raw.slice(0, from) + START_MARK + raw.slice(from, to) + END_MARK + raw.slice(to);
  const collapsed = marked.replace(/\s+/g, " ");
  // The end mark follows the start mark, which is removed before the end: its index drops by one.
  const rawStart = collapsed.indexOf(START_MARK);
  const rawEnd = collapsed.indexOf(END_MARK) - 1;
  const unmarked = collapsed.replace(START_MARK, "").replace(END_MARK, "");
  const lead = unmarked.length - unmarked.trimStart().length;
  const text = unmarked.trim();
  return windowAround(
    text,
    Math.max(0, rawStart - lead),
    Math.max(0, rawEnd - lead),
    PARAGRAPH_MAX_CHARS,
  );
}

/** The text nodes of `block` that the reader can see, in document order. */
function visibleTextNodes(doc: Document, block: Element): Text[] {
  const walker = doc.createTreeWalker(block, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => acceptVisible(doc, node),
  });
  const texts: Text[] = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) texts.push(node as Text);
  }
  return texts;
}

/** REJECT prunes a hidden node with its whole subtree; SKIP passes over a visible element; text is kept when visible. */
function acceptVisible(doc: Document, node: Node): number {
  if (isInClosedDetails(node)) return NodeFilter.FILTER_REJECT;
  if (node.nodeType === Node.ELEMENT_NODE) {
    return isHiddenElement(doc, node as Element) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
  }
  const parent = node.parentElement;
  const hidden = parent !== null && computedStyle(doc, parent)?.visibility === "hidden";
  return hidden ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
}

/** A closed details shows only its summary: every other child of it is hidden. */
function isInClosedDetails(node: Node): boolean {
  const parent = node.parentElement;
  if (parent === null || parent.localName !== "details" || parent.hasAttribute("open")) return false;
  return !(node.nodeType === Node.ELEMENT_NODE && (node as Element).localName === "summary");
}

function isHiddenElement(doc: Document, element: Element): boolean {
  if (SKIPPED_ELEMENTS.has(element.localName) || element.hasAttribute("hidden")) return true;
  return computedStyle(doc, element)?.display === "none";
}

function computedStyle(doc: Document, element: Element): CSSStyleDeclaration | null {
  return doc.defaultView?.getComputedStyle(element) ?? null;
}

/**
 * The character offset of a point in the visible text: the length of the visible text nodes before the point, plus
 * the point's own offset when it lies in a visible text node. A point inside hidden content maps to the visible text
 * before it, so a selection lying wholly in hidden content gets an empty range.
 */
function offsetInVisible(doc: Document, visible: readonly Text[], node: Node, offset: number): number {
  const probe = doc.createRange();
  let before = 0;
  for (const text of visible) {
    probe.selectNodeContents(text);
    const order = probe.comparePoint(node, offset);
    if (order < 0) return before;
    if (order === 0) return node === text ? before + offset : before;
    before += text.length;
  }
  return before;
}

/** The window of at most `max` characters that holds text[from, to): the selection first, then the text around it. */
function windowAround(text: string, from: number, to: number, max: number): string {
  if (text.length <= max) return text;
  if (to - from >= max) return sliceWhole(text, from, from + max);
  const lead = Math.floor((max - (to - from)) / 2);
  const start = Math.min(Math.max(0, from - lead), text.length - max);
  return sliceWhole(text, start, start + max);
}

/** text.slice(start, end), with each edge moved inward off a surrogate pair so no lone surrogate is cut. */
function sliceWhole(text: string, start: number, end: number): string {
  let from = start;
  let to = end;
  if (from > 0 && isLowSurrogate(text.charCodeAt(from)) && isHighSurrogate(text.charCodeAt(from - 1))) from += 1;
  if (to < text.length && isLowSurrogate(text.charCodeAt(to)) && isHighSurrogate(text.charCodeAt(to - 1))) to -= 1;
  return text.slice(from, to);
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}
