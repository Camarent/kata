/**
 * Floating card, pin, menus, popovers and page overlay styles. Ported from the approved
 * prototype stylesheet; the dev bar and the sample page shell are left out. Tokens come from
 * tokens.ts so both stylesheets read the same colours. Every interactive control is at least
 * 36px tall and wide; hover rules change no size, margin or border width.
 */
import { STATUS_RULES_CSS } from "./panelCss";
import { SHARED_RULES_CSS } from "./sharedCss";
import { TOKENS_CSS } from "./tokens";

export const CARD_RULES_CSS = `
.kata-float { position: absolute; z-index: var(--z-float); right: 20px; bottom: 20px; display: flex; flex-direction: column; align-items: flex-end; gap: var(--space-2); font-family: var(--font-body); font-size: var(--font-size); line-height: 1.4; }
.pinwrap { display: flex; align-items: center; gap: var(--space-2); background: var(--color-bg); border: 1px solid var(--color-border); border-radius: 28px; padding: 4px 10px 4px 4px; box-shadow: var(--shadow); }
.pinbtn { min-height: 36px; min-width: 36px; background: none; border: 0; padding: 2px; border-radius: 50%; cursor: pointer; color: var(--color-text); display: flex; }
.pinbtn svg { width: 36px; height: 36px; }
.pinbtn.alert svg { animation: wiggle 1.6s ease-in-out infinite; }
@keyframes wiggle { 0%,100% { transform: rotate(0); } 20% { transform: rotate(-12deg); } 40% { transform: rotate(10deg); } 60% { transform: rotate(-6deg); } }
.drag { min-height: 36px; min-width: 36px; cursor: grab; touch-action: none; color: var(--color-text-muted); background: none; border: 0; padding: 4px; font-size: 14px; }
.pincount { font-size: 13px; font-weight: 600; }
.card { width: min(300px, calc(100vw - 40px)); background: var(--color-bg); border: 1px solid var(--color-border); border-radius: 10px; box-shadow: var(--shadow); padding: var(--space-3); }
.card header { display: flex; align-items: center; gap: var(--space-2); margin-bottom: var(--space-2); }
.card header h2 { flex: 1; margin: 0; font-size: 16px; }
.x { min-height: 36px; min-width: 36px; padding: 0 8px; background: none; border: 0; color: var(--color-text-muted); cursor: pointer; font: inherit; }
.counts { display: flex; gap: var(--space-2); margin: var(--space-2) 0; }
.count { flex: 1; text-align: center; border-radius: var(--radius); padding: 6px 2px; border: 1px solid var(--color-border); font-size: 12px; }
.count b { display: block; font-size: 20px; }
.count.new { background: var(--color-new-tint); }
.count.learning { background: var(--color-learning-tint); }
.count.known { background: var(--color-known-tint); }
.cloud { position: relative; max-width: 260px; background: var(--color-bg); border: 1px solid var(--color-border); border-radius: 14px; padding: 10px 34px 10px 12px; box-shadow: var(--shadow); font-size: 14px; }
.cloud::after { content: ""; position: absolute; bottom: -8px; right: 30px; width: 14px; height: 14px; background: var(--color-bg); border-right: 1px solid var(--color-border); border-bottom: 1px solid var(--color-border); transform: rotate(45deg); }
.cloud .x { position: absolute; top: 4px; right: 4px; min-height: 36px; min-width: 36px; padding: 0 6px; }

.kata-popover { position: fixed; z-index: var(--z-menu); display: flex; flex-direction: column; gap: var(--gap); width: min(260px, calc(100% - 16px)); background: var(--color-bg); border: 1px solid var(--color-border); border-radius: 8px; box-shadow: var(--shadow); padding: var(--gap-lg); font-size: 14px; }
.kata-popover[hidden] { display: none; }
.kata-popover > *, .kata-popover .row, .kata-popover p { margin: 0; }
.kata-popover h2 { font-size: 15px; margin: 0; }
.title { margin: 0; font-size: 15px; font-weight: 600; }
.concept, .word { margin: 0; font-weight: 600; }
.definition { margin: 0; font-size: 13px; }
.no-scan, .server-down, .needs-scan, .queued, .offline, .no-meaning, .panel-note, .focus-note, .page-text, .ends-after, .duration, .ends-at, .joke, .menu-status, .menu-note { margin: 0; font-size: var(--font-size-small); color: var(--color-text-muted); }
.candidates, .topics, .menu-list { display: flex; flex-direction: column; gap: var(--space-1); margin: 0; padding: 0; list-style: none; }
.card-main, .card-scan, .card-summary, .concept-actions, .pin-menu, .hl-which-one, .hl-hover-menu, .list-picker, .joke-cloud { display: flex; flex-direction: column; gap: var(--space-2); }
.quiz-pin-count { font-size: 13px; font-weight: 600; }
.menu-undo, .menu-exam-mode, .not-this-meaning, .candidate, .page-changed-action { font: inherit; color: var(--color-text); background: var(--color-bg); border: 1px solid var(--color-border); border-radius: var(--radius); padding: 6px 12px; min-height: 36px; min-width: 36px; cursor: pointer; }
`;

/**
 * Page-element rules: the extension marks host page content with these classes (word highlights,
 * block outlines, figure pins), so their elements sit outside every overlay root and the rules
 * cannot carry a root prefix. This allow-list is the only unscoped part of CARD_CSS; the
 * host-isolation test in uiCss.test.ts fails on any other bare selector.
 */
const PAGE_RULES_CSS = `
.block { position: relative; border: 2px solid transparent; border-radius: 6px; padding: 2px 44px 2px 6px; margin: 4px -8px; }
.block:hover, .block:focus-within { outline: 2px solid var(--color-border); outline-offset: -2px; }
.block[data-bstate="known"]:hover, .block[data-bstate="known"]:focus-within { outline-color: var(--color-known); }
.block[data-bstate="learning"]:hover, .block[data-bstate="learning"]:focus-within { outline-color: var(--color-learning); outline-style: dashed; }
.block[data-bstate="new"]:hover, .block[data-bstate="new"]:focus-within { outline-color: var(--color-new); outline-style: dotted; }
.block[data-bstate="mixed"]:hover, .block[data-bstate="mixed"]:focus-within { outline-style: dashed; outline-color: var(--color-accent); }
.block .bicon { position: absolute; top: 4px; right: 4px; width: 36px; display: flex; justify-content: center; visibility: hidden; font-family: var(--font-body); }
.block:hover .bicon, .block:focus-within .bicon, .bicon.open { visibility: visible; }
.badge { display: inline-block; font-family: var(--font-body); font-size: 12px; border-radius: 10px; padding: 1px 8px; border: 1px solid var(--color-border); background: var(--color-surface); color: var(--color-text); white-space: nowrap; }
.badge.known { background: var(--color-known-tint); border-color: var(--color-known); }
.badge.learning { background: var(--color-learning-tint); border-color: var(--color-learning); }
.badge.new { background: var(--color-new-tint); border-color: var(--color-new); }
.badge.mixed { border-style: dashed; border-color: var(--color-accent); }
.kata-image-pin { position: absolute; min-height: 36px; min-width: 36px; }
.fig { position: relative; }
.fig:hover .kata-image-pin, .fig:focus-within .kata-image-pin { visibility: visible; }
.fig svg { display: block; width: 100%; max-width: 560px; height: auto; border: 1px solid var(--color-border); border-radius: 6px; background: var(--color-surface); }
.fig svg text { fill: var(--color-text); font-family: var(--font-body); paint-order: stroke; stroke: var(--color-surface); stroke-width: 4px; stroke-linejoin: round; }
.fig svg .ln { stroke: var(--color-text); }
.hl { border-radius: 3px; padding: 0 2px; cursor: pointer; border-bottom: 2px solid transparent; }
.hl[data-state="known"] { background: var(--color-known-tint); border-bottom-color: var(--color-known); }
.hl[data-state="learning"] { background: var(--color-learning-tint); border-bottom-color: var(--color-learning); border-bottom-style: dashed; }
.hl[data-state="new"] { background: var(--color-new-tint); border-bottom-color: var(--color-new); border-bottom-style: dotted; }
.hl[data-state="ambiguous"] { border-bottom-color: var(--color-text-muted); border-bottom-style: dashed; }
.hl[data-state="ambiguous"]::after { content: "?"; font-size: 0.75em; vertical-align: super; margin-left: 1px; color: var(--color-text-muted); }
.hl.sync { position: relative; }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--color-warning); vertical-align: middle; margin-left: 3px; }
.dot.up { background: var(--color-known); }
.dot.down { background: var(--color-error); }
`;

/**
 * Roots of the extension's own UI inside a host page: the floating pin, the card host, and the
 * overlays that overlayHost appends to the page body (menus, popovers, the quiz pin, the image
 * pin). Every root carries a `kata-` prefix so a host page class of the same name never matches.
 */
export const OVERLAY_ROOTS = [
  ".kata-float",
  ".kata-card-host",
  ".kata-popover",
  ".kata-block-menu",
  ".kata-image-pin-menu",
  ".kata-quiz-pin",
  ".kata-image-pin",
];

/** Page elements that only read the colour tokens; they get the tokens but none of the base rules. */
export const TOKEN_ONLY_ROOTS = [".hl", ".block", ".fig", ".badge", ".dot"];

/** Classes of the page-element rules in PAGE_RULES_CSS, the allow-list of unscoped selectors. */
export const PAGE_ELEMENT_CLASSES = ["hl", "block", "fig", "badge", "dot", "kata-image-pin", "bicon"];

/** Prefixes one selector with every root; `*` also matches the root itself, and a selector that already starts at a root stays as it is. */
function scopeSelector(selector: string, roots: string[]): string[] {
  if (selector === "*") return roots.flatMap((root) => [root, `${root} *`]);
  const rootClass = selector.match(/^\.([a-z][a-z0-9-]*)/);
  if (rootClass && roots.includes(`.${rootClass[1]}`)) return [selector];
  return roots.map((root) => `${root} ${selector}`);
}

/**
 * Scopes a stylesheet to the overlay roots so its rules never reach host page elements. `:root`
 * becomes the token roots; `@media` bodies are scoped recursively, other at-rules pass through.
 */
function scopeCss(css: string, roots: string[], tokenRoots: string[]): string {
  let out = "";
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf("{", i);
    if (open < 0) break;
    const head = css.slice(i, open).trim();
    let depth = 1;
    let j = open + 1;
    while (j < css.length && depth > 0) {
      depth += css[j] === "{" ? 1 : css[j] === "}" ? -1 : 0;
      j += 1;
    }
    const body = css.slice(open + 1, j - 1);
    if (head.startsWith("@media")) {
      out += `${head} {\n${scopeCss(body, roots, tokenRoots)}}\n`;
    } else if (head.startsWith("@")) {
      out += `${head} {${body}}\n`;
    } else {
      const selectors = head
        .split(",")
        .map((s) => s.trim())
        .flatMap((s) => (s.startsWith(":root") ? tokenRoots.map((root) => root + s.slice(":root".length)) : scopeSelector(s, roots)));
      out += `${selectors.join(", ")} {${body}}\n`;
    }
    i = j;
  }
  return out;
}

/**
 * Card and page overlay styles injected into the host page head: tokens, the shared base, the
 * status rules and the overlay rules, all scoped to the overlay roots so no selector reaches
 * host page elements, then the allow-listed page-element rules.
 */
export const CARD_CSS =
  scopeCss(TOKENS_CSS + SHARED_RULES_CSS + STATUS_RULES_CSS + CARD_RULES_CSS, OVERLAY_ROOTS, [
    ...OVERLAY_ROOTS,
    ...TOKEN_ONLY_ROOTS,
  ]) + PAGE_RULES_CSS;
