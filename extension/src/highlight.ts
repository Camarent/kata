import { BLOCK_ATTR, MEMBER_ATTR, isInSkipped } from "./scanner";
import type { JobStatus } from "./coreClient";
import type { ScanConceptItem } from "./coreClientTypes";
import type { LastActionStore } from "./ui/undo";

/** Result of one scanned block: the block id, the job answer for it, and the concepts found in it. */
export interface HighlightResult {
  blockId: string;
  topic: JobStatus["topic"];
  known: boolean | null;
  concepts?: ScanConceptItem[];
}

/** Class put on a block whose topic the user already knows. */
export const CLASS_KNOWN = "kata-known";
/** Class put on a block whose topic is new to the user. */
export const CLASS_NEW = "kata-new";
/**
 * Id of the style tag used only where the browser has no adoptable stylesheets. Highlights mark page
 * text, so their rules go on the document, not in a shadow root.
 */
export const STYLE_ID = "kata-highlight-style";
/** Class of the word span wrapped around each concept word in a block. */
export const CLASS_HL = "hl";
/** Attribute on a word span holding its concept id; absent when the concept is null. */
const ATTR_CONCEPT = "data-kata-concept";
/** Marker attribute on every word span this module creates; unwrap touches only marked spans. */
const ATTR_HL = "data-kata-hl";
/** Attribute on a word span holding the review state of its concept. */
const ATTR_STATE = "data-state";

/**
 * Translucent background of a word span per concept state. Translucent so the page text keeps its
 * contrast on dark pages; the colour of the text itself is inherited.
 */
const WORD_STATE_BACKGROUND = {
  known: "rgba(46, 160, 67, 0.28)",
  learning: "rgba(210, 153, 34, 0.32)",
  new: "rgba(128, 128, 128, 0.24)",
} as const satisfies Record<ScanConceptItem["state"], string>;

/** Highlight rules; the colours are the fallbacks of the page-level custom properties. */
const HIGHLIGHT_CSS = `
.${CLASS_KNOWN} { background-color: var(--kata-hl-known, #e6f4ea); }
.${CLASS_NEW} { background-color: var(--kata-hl-new, #fff4d6); }
.${CLASS_HL} { color: inherit; }
${Object.entries(WORD_STATE_BACKGROUND)
  .map(([state, colour]) => `.${CLASS_HL}[${ATTR_STATE}="${state}"] { background-color: ${colour}; }`)
  .join("\n")}
`;

/** Scan item behind each word span, keyed by the span element. */
const spanItems = new WeakMap<HTMLElement, ScanConceptItem>();
/** The adopted sheet holding the highlight rules, one per document. */
const sheetByDoc = new WeakMap<Document, CSSStyleSheet>();

/** The scan item a `.hl` word span stands for, or undefined for any other element. */
export function highlightItem(span: HTMLElement): ScanConceptItem | undefined {
  return spanItems.get(span);
}

/**
 * Adds the highlight rules to the document once. Where the browser has adoptable stylesheets the
 * rules go in an adopted sheet; otherwise a single style tag with STYLE_ID is used.
 */
function ensureStyle(doc: Document): void {
  if (supportsAdoptedSheets(doc)) {
    try {
      let sheet = sheetByDoc.get(doc);
      if (sheet === undefined) {
        sheet = new CSSStyleSheet();
        sheet.replaceSync(HIGHLIGHT_CSS);
        sheetByDoc.set(doc, sheet);
      }
      if (!doc.adoptedStyleSheets.includes(sheet)) doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
      return;
    } catch {
      // Firefox refuses a content script's constructed sheet on the page document: use a style element.
      sheetByDoc.delete(doc);
    }
  }
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = HIGHLIGHT_CSS;
  (doc.head ?? doc.documentElement).appendChild(style);
}

function supportsAdoptedSheets(doc: Document): boolean {
  return typeof CSSStyleSheet === "function" && "adoptedStyleSheets" in doc;
}

/** Removes the highlight rules added by ensureStyle, from either branch. */
function removeStyle(doc: Document): void {
  const sheet = sheetByDoc.get(doc);
  if (sheet !== undefined && supportsAdoptedSheets(doc)) {
    doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter((adopted) => adopted !== sheet);
  }
  doc.getElementById(STYLE_ID)?.remove();
}

/** Block elements of the page, keyed by their `data-kata-block` ids (a split group lists several, space-separated). */
function blocksById(doc: Document): Map<string, HTMLElement> {
  const map = new Map<string, HTMLElement>();
  for (const el of Array.from(doc.querySelectorAll<HTMLElement>(`[${BLOCK_ATTR}]`))) {
    const attr = el.getAttribute(BLOCK_ATTR);
    if (attr === null) continue;
    for (const id of attr.split(/\s+/)) {
      if (id) map.set(id, el);
    }
  }
  return map;
}

/** Replace every word span this module made under `scope` by its text, merging the text back together. */
function unwrapWords(scope: ParentNode): void {
  for (const span of Array.from(scope.querySelectorAll<HTMLElement>(`span[${ATTR_HL}]`))) {
    const parent = span.parentNode;
    if (!parent) continue;
    span.replaceWith(...Array.from(span.childNodes));
    parent.normalize();
  }
}

/** A text node of a block and where its text starts in the block's joined text. */
interface TextPiece {
  node: Text;
  start: number;
}

/**
 * The text of `root` joined in document order, with the text nodes that make it up. Text in a skipped
 * element adds only a line break, so no word matches across it.
 */
function wordTextOf(root: HTMLElement): { text: string; pieces: TextPiece[] } {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const pieces: TextPiece[] = [];
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (parent && isInSkipped(parent)) {
      text += "\n";
      continue;
    }
    pieces.push({ node: node as Text, start: text.length });
    text += node.textContent ?? "";
  }
  return { text, pieces };
}

/** Once-per-section key of a concept: its id, else its lowercased word. */
function conceptKey(item: ScanConceptItem): string {
  return item.conceptId !== null ? `id:${item.conceptId}` : `word:${item.word.toLowerCase()}`;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Wrap each occurrence of a concept word in the block text in a `.hl` span. Words match whole
 * (no letter or digit next to them), longest first. Text nodes are split, never copied, so the
 * text content is unchanged. A word absent from the block adds nothing.
 */
function wrapWords(block: HTMLElement, concepts: ScanConceptItem[]): Set<string> {
  const matched = new Set<string>();
  const byWord = new Map<string, ScanConceptItem>();
  for (const item of concepts) {
    const key = item.word.toLowerCase();
    if (item.word !== "" && !byWord.has(key)) byWord.set(key, item);
  }
  if (byWord.size === 0) return matched;
  // One capture group per word, longest first: the group that matched names the concept, so the
  // case folding of the `iu` flags (a long s matches "s") never needs a lookup of the matched text.
  const entries = [...byWord.values()].sort((a, b) => b.word.length - a.word.length);
  const alternatives = entries.map((item) => `(${escapeRegExp(item.word.toLowerCase())})`).join("|");
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{N}])`, "giu");
  const { text, pieces } = wordTextOf(block);
  const ranges: { start: number; end: number; item: ScanConceptItem }[] = [];
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    const group = match.findIndex((value, i) => i > 0 && value !== undefined);
    const item = entries[group - 1];
    if (!item) continue;
    ranges.push({ start, end: start + match[0].length, item });
    matched.add(conceptKey(item));
  }
  if (ranges.length === 0) return matched;
  const doc = block.ownerDocument;
  // A match that crosses text nodes (a link or italics inside the term) gives one span per text piece.
  for (const piece of pieces) {
    const data = piece.node.data;
    const pieceEnd = piece.start + data.length;
    const cuts = ranges.filter((range) => range.end > piece.start && range.start < pieceEnd);
    if (cuts.length === 0) continue;
    const fragment = doc.createDocumentFragment();
    let last = 0;
    for (const range of cuts) {
      const from = Math.max(range.start, piece.start) - piece.start;
      const to = Math.min(range.end, pieceEnd) - piece.start;
      const span = doc.createElement("span");
      span.className = CLASS_HL;
      span.setAttribute(ATTR_HL, "");
      if (range.item.conceptId !== null) span.setAttribute(ATTR_CONCEPT, String(range.item.conceptId));
      span.setAttribute(ATTR_STATE, range.item.state);
      span.textContent = data.slice(from, to);
      spanItems.set(span, range.item);
      fragment.append(data.slice(last, from), span);
      last = to;
    }
    fragment.append(data.slice(last));
    piece.node.replaceWith(fragment);
  }
  return matched;
}

/** Member elements of the page keyed by block id: every element whose text went into that block. */
function membersById(doc: Document): Map<string, HTMLElement[]> {
  const map = new Map<string, HTMLElement[]>();
  for (const el of Array.from(doc.querySelectorAll<HTMLElement>(`[${MEMBER_ATTR}]`))) {
    for (const id of (el.getAttribute(MEMBER_ATTR) ?? "").split(/\s+/)) {
      if (id) map.set(id, [...(map.get(id) ?? []), el]);
    }
  }
  return map;
}

/**
 * The elements a section's words are searched in: the members of all its block ids (every chunk of a
 * split group), the body elements first and the group element (the heading, when there is one) last.
 * Falls back to the group element.
 */
function sectionMembers(el: HTMLElement, members: Map<string, HTMLElement[]>): HTMLElement[] {
  const found = new Set<HTMLElement>();
  for (const id of (el.getAttribute(BLOCK_ATTR) ?? "").split(/\s+/)) {
    for (const member of members.get(id) ?? []) found.add(member);
  }
  if (found.size === 0) return [el];
  const body = [...found].filter((member) => member !== el);
  return found.has(el) ? [...body, el] : body;
}

/**
 * Mark each block with a topic: `kata-known` when the user knows the topic,
 * `kata-new` when not. Results without a topic, or with a null `known`, leave
 * the block alone. Concept words of a marked block are wrapped in `.hl` spans.
 * Only classes and word spans change; text content is never altered.
 */
export function applyHighlights(doc: Document, results: HighlightResult[]): void {
  const blocks = blocksById(doc);
  const members = membersById(doc);
  ensureStyle(doc);
  // Chunks of one split group share an element: collect them per element so it is unwrapped and
  // classed once. The last applied result sets the class; the concepts of all its chunks are wrapped.
  const byEl = new Map<HTMLElement, { known: boolean; concepts: ScanConceptItem[] }>();
  for (const result of results) {
    if (result.topic === null || result.known === null) continue;
    const el = blocks.get(result.blockId);
    if (!el) continue;
    const entry = byEl.get(el) ?? { known: result.known, concepts: [] };
    entry.known = result.known;
    entry.concepts.push(...(result.concepts ?? []));
    byEl.set(el, entry);
  }
  for (const [el, { known, concepts }] of byEl) {
    el.classList.remove(CLASS_KNOWN, CLASS_NEW);
    el.classList.add(known ? CLASS_KNOWN : CLASS_NEW);
    const scope = sectionMembers(el, members);
    for (const member of scope) unwrapWords(member);
    // Each concept is marked once per section: in the first body element that has it, the heading last.
    const marked = new Set<string>();
    for (const member of scope) {
      const pending = concepts.filter((item) => !marked.has(conceptKey(item)));
      for (const key of wrapWords(member, pending)) marked.add(key);
    }
  }
}

/**
 * Sets each word span's state to the page's state for its concept, so the marks follow the record.
 * Spans of a concept the page has not seen keep their state; span text and classes are not touched.
 */
export function syncWordStates(
  doc: Document,
  stateOf: (conceptId: number) => ScanConceptItem["state"] | undefined,
): void {
  for (const span of Array.from(doc.querySelectorAll<HTMLElement>(`.${CLASS_HL}[${ATTR_CONCEPT}]`))) {
    const state = stateOf(Number(span.getAttribute(ATTR_CONCEPT)));
    if (state !== undefined) span.setAttribute(ATTR_STATE, state);
  }
}

/**
 * Runs on each change of the page's last-action store: refreshes the pin's Undo and sets the word
 * marks to the store. Returns the unsubscribe function.
 */
export function followLastAction(
  store: LastActionStore,
  doc: Document,
  refreshUndo: () => void,
): () => void {
  return store.subscribe(() => {
    refreshUndo();
    syncWordStates(doc, (conceptId) => store.stateOf(conceptId));
  });
}

/** Remove the word spans, the highlight classes and the style tag, restoring the page markup. */
export function clearHighlights(doc: Document): void {
  unwrapWords(doc);
  for (const el of Array.from(doc.querySelectorAll<HTMLElement>(`[${BLOCK_ATTR}]`))) {
    el.classList.remove(CLASS_KNOWN, CLASS_NEW);
    // classList.remove leaves an empty class attribute behind; drop it so the markup matches the original.
    if (el.classList.length === 0) el.removeAttribute("class");
  }
  removeStyle(doc);
}
