import type { Block } from "./types";

/** Blocks shorter than this many characters merge into a neighbour instead of being dropped. */
export const DEFAULT_MIN_CHARS = 20;
/** A group longer than this many characters is split into several blocks at unit boundaries (about 500-800 tokens). */
export const CHUNK_CHARS = 2600;

/** Attribute set on each emitted block element; highlight.ts reads it. A group split into several blocks lists all its block ids, space-separated. */
export const BLOCK_ATTR = "data-kata-block";

/** Attribute on every element whose text went into a block: the block ids of its text, space-separated. highlight.ts marks words in these elements. */
export const MEMBER_ATTR = "data-kata-member";

/** Attribute on every element kata appends to the page (shadow host, page-changed box): never scanned, never a page change. */
export const OWN_ELEMENT_ATTR = "data-kata-own";

const HEADING_SELECTOR = "h1, h2, h3";
const TEXT_SELECTOR = "p, li, blockquote, pre, td, th, dd";
const SKIPPED_TAGS = ["script", "style", "nav", "footer", "aside", "sup", "figcaption"];
const SKIPPED_ROLES = ["navigation", "contentinfo", "complementary"];
/** Heading texts that open a page-furniture section: everything under them is dropped. */
const FURNITURE_HEADINGS = ["references", "see also", "books", "further reading"];
/** Cookie banners announce themselves through an aria-label or class mentioning cookies. */
const COOKIE_HINT = /cookie/i;
/** Page containers: a cookie hint on them would drop every block, so they never count as banners. */
const CONTAINER_TAGS = ["html", "body", "main"];

export interface ScanOptions {
  minChars?: number;
  chunkChars?: number;
}

/** One text unit of a group: the element it came from and its text. */
interface Part {
  el: HTMLElement;
  text: string;
}

/** Text of one block and the elements whose text it holds. */
interface Chunk {
  text: string;
  els: HTMLElement[];
}

/** Heading or text element plus the text collected under it. */
interface Group {
  el: HTMLElement;
  parts: Part[];
  /** Text of the heading this group sits under (its own text for a heading group). */
  heading?: string;
}

/** True when the element itself is skipped (not its ancestors). */
function isSkippedNode(el: Element): boolean {
  const role = el.getAttribute("role");
  if (
    el.hasAttribute(OWN_ELEMENT_ATTR) ||
    SKIPPED_TAGS.includes(el.localName) ||
    (role !== null && SKIPPED_ROLES.includes(role)) ||
    el.hasAttribute("hidden") ||
    (el as HTMLElement).style?.display === "none"
  ) {
    return true;
  }
  if (CONTAINER_TAGS.includes(el.localName)) return false;
  return (
    COOKIE_HINT.test(el.getAttribute("aria-label") ?? "") ||
    COOKIE_HINT.test(el.getAttribute("class") ?? "")
  );
}

/** True when the element or any ancestor is skipped. */
export function isInSkipped(el: Element): boolean {
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    if (isSkippedNode(cur)) return true;
  }
  return false;
}

/** Text of a node, leaving out skipped descendants (script, style, sup, hidden...). */
function textOf(node: Node, skipLinks = false): string {
  let out = "";
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      out += child.textContent ?? "";
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      const el = child as Element;
      if (isSkippedNode(el) || (skipLinks && el.localName === "a")) continue;
      out += textOf(el, skipLinks);
    }
  }
  return out;
}

function clean(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** True when the heading opens a furniture section (References, See also, ...). */
function isFurnitureHeading(el: Element): boolean {
  const text = clean(textOf(el)).toLowerCase().replace(/:$/, "");
  return FURNITURE_HEADINGS.includes(text);
}

/** True for a unit that carries no text of its own outside its links (link-only, link lists). */
function isLinkOnly(el: Element): boolean {
  return el.querySelector("a") !== null && clean(textOf(el, true)) === "";
}

/**
 * Walk the body in document order. Each heading opens a group that takes the
 * text units after it. Text units before any heading (or on a page without
 * headings) become one group each. Furniture sections (by heading text) and
 * page furniture (nav, footer, aside, cookie banners) are skipped.
 */
function collectGroups(doc: Document): Group[] {
  const root = doc.body;
  if (!root) return [];
  const groups: Group[] = [];
  let open: Group | null = null;
  let furniture = false;
  const nodes = root.querySelectorAll<HTMLElement>(`${HEADING_SELECTOR}, ${TEXT_SELECTOR}`);
  for (const el of Array.from(nodes)) {
    if (isInSkipped(el)) continue;
    if (el.matches(HEADING_SELECTOR)) {
      furniture = isFurnitureHeading(el);
      if (furniture) {
        open = null;
        continue;
      }
      open = { el, parts: [{ el, text: textOf(el) }], heading: textOf(el) };
      groups.push(open);
      continue;
    }
    if (furniture) continue;
    // A unit holding a smaller unit (li > p) is skipped: the inner one is scanned.
    if (el.querySelector(TEXT_SELECTOR)) continue;
    if (isLinkOnly(el)) continue;
    const text = textOf(el);
    if (!text) continue;
    if (open) {
      open.parts.push({ el, text });
    } else {
      groups.push({ el, parts: [{ el, text }] });
    }
  }
  return groups;
}

/** Merge each group shorter than minChars into its previous neighbour (or the next one when it is first). */
function mergeShort(groups: Group[], minChars: number): Group[] {
  const out: Group[] = [];
  let pending: Group | null = null;
  for (const group of groups) {
    if (clean(group.parts.map((part) => part.text).join(" ")).length >= minChars) {
      if (pending) {
        group.parts.unshift(...pending.parts);
        pending = null;
      }
      out.push(group);
      continue;
    }
    const last = out.length > 0 ? out[out.length - 1] : undefined;
    if (last) last.parts.push(...group.parts);
    else if (pending) pending.parts.push(...group.parts);
    else pending = group;
  }
  if (pending) out.push(pending);
  return out;
}

/** Split a group's parts into chunk texts of at most chunkChars, cut only at unit boundaries. */
function splitGroup(group: Group, chunkChars: number): Chunk[] {
  const chunks: Chunk[] = [];
  let current: Part[] = [];
  let currentLen = 0;
  for (const part of group.parts) {
    const text = clean(part.text);
    if (!text) continue;
    const len = currentLen === 0 ? text.length : currentLen + 1 + text.length;
    if (current.length > 0 && len > chunkChars) {
      chunks.push(chunkOf(current));
      current = [];
      currentLen = 0;
    }
    current.push({ el: part.el, text });
    currentLen = currentLen === 0 ? text.length : currentLen + 1 + text.length;
  }
  if (current.length > 0) chunks.push(chunkOf(current));
  return chunks;
}

/** Chunk of the parts: their cleaned texts joined by one space, and their elements. */
function chunkOf(parts: Part[]): Chunk {
  return { text: parts.map((part) => part.text).join(" "), els: parts.map((part) => part.el) };
}

/**
 * Block id: `b` plus the FNV-1a 32-bit hash of the block text as 8 hex digits.
 * The same text gets the same id no matter which blocks sit before it.
 */
export function hashId(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `b${(h >>> 0).toString(16).padStart(8, "0")}`;
}

/**
 * Split a page into readable blocks. Short neighbours merge, long groups split
 * at unit boundaries, and each block id is the hash of its text (suffixed on
 * collision, so identical texts still get distinct ids). The group element
 * gets `data-kata-block` with every chunk id, space-separated.
 */
export function scanBlocks(doc: Document, opts: ScanOptions = {}): Block[] {
  const minChars = opts.minChars ?? DEFAULT_MIN_CHARS;
  const chunkChars = opts.chunkChars ?? CHUNK_CHARS;
  const blocks: Block[] = [];
  const usedIds = new Set<string>();
  // Member ids of the elements in this scan: a rescan drops the ids of the previous one first.
  const members = new Map<HTMLElement, string[]>();
  for (const stale of Array.from(doc.querySelectorAll<HTMLElement>(`[${MEMBER_ATTR}]`))) {
    stale.removeAttribute(MEMBER_ATTR);
  }
  for (const group of mergeShort(collectGroups(doc), minChars)) {
    const chunks = splitGroup(group, chunkChars);
    const ids: string[] = [];
    for (const chunk of chunks) {
      const text = chunk.text;
      let id = hashId(text);
      if (usedIds.has(id)) {
        let n = 2;
        while (usedIds.has(`${id}-${n}`)) n++;
        id = `${id}-${n}`;
      }
      usedIds.add(id);
      ids.push(id);
      blocks.push(group.heading ? { id, text, el: group.el, heading: group.heading } : { id, text, el: group.el });
      for (const el of chunk.els) {
        members.set(el, [...(members.get(el) ?? []), id]);
      }
    }
    group.el.setAttribute(BLOCK_ATTR, ids.join(" "));
  }
  for (const [el, ids] of members) el.setAttribute(MEMBER_ATTR, ids.join(" "));
  return blocks;
}
