import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PANEL_CSS } from "../src/ui/panelCss";
import { CARD_CSS, OVERLAY_ROOTS, PAGE_ELEMENT_CLASSES, TOKEN_ONLY_ROOTS } from "../src/ui/cardCss";
import { TOKENS_CSS } from "../src/ui/tokens";

interface CssRule {
  selectors: string[];
  decls: Map<string, string>;
}

/** Flattens a stylesheet into rules; @media and @keyframes bodies are read as plain rules. */
function parseRules(css: string): CssRule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: CssRule[] = [];
  for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1].split(",").map((s) => s.trim()).filter((s) => s.length > 0);
    const decls = new Map<string, string>();
    for (const part of m[2].split(";")) {
      const colon = part.indexOf(":");
      if (colon < 0) continue;
      decls.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim());
    }
    rules.push({ selectors, decls });
  }
  return rules;
}

const CARD_RULES = parseRules(CARD_CSS);
const RULES = [...parseRules(PANEL_CSS), ...CARD_RULES];

/** Source folders are resolved from this test file, so the test does not depend on the working directory. */
const CARD_DIR = join(__dirname, "../src/ui/card");
const OVERLAY_DIR = join(__dirname, "../src/ui/overlay");

/** Selectors that are controls: a rule naming one may not set a min size below 36px. */
const INTERACTIVE = /\.(btn|tab|connind|pinbtn|drag|x|choice|thead|rname|kata-image-pin)(?![\w-])|(^|[\s>+~])(input|select|textarea)(?![\w-])/;

/** The compound a selector styles: `.thead .tn` styles `.tn`, `.rrow .rname` styles `.rname`. */
function lastCompound(selector: string): string {
  return selector.split(/[\s>+~]+/).pop() ?? "";
}

/** Properties that give a rule a size; a sized control rule must carry a 36px minimum itself. */
const SIZE_PROPS = ["width", "height", "min-width", "min-height"];

/** Bare control selectors that must carry a 36px minimum height and width. */
const REQUIRED_TARGETS = [".btn", ".tab", ".connind", ".pinbtn", ".drag", ".x", ".choice", ".thead", ".rrow .rname", ".kata-image-pin"];

/** Class names of the approved prototype stylesheet, minus the dev bar, drawer and sample page. */
const PROTOTYPE_CLASSES = ("alert badge banner bar bicon block btn card card-item check chev choice cloud cnt confirm connind count counts danger def dot down drag err field fig flash hl ib ibgroup ibrow ico indent known learning ln mc mcs mixed muted new nm note ok on open panel-head path pinbtn pincount pinwrap primary right rname row rows rrow rvsearch s-known s-learning s-new seg sel selwrap sg shell sico small space st-known st-learning st-mixed st-new stack sync tab tabs tag thead title tn tnode topic tree up warn wrong x").split(" ").filter((n) => n !== "shell");

/**
 * The class argument of `el(tag, text, "classes")`, `button(label, onClick, "classes")`,
 * `menuButton(doc, label, "classes")`, a `.className = "classes"` assignment a Preact `className: "classes"` prop or `class="classes"` attribute, a `.classList.add("classes")`
 * or `.setAttribute("class", "classes")` call. Quoted or template text, one literal per call.
 */
const CLASS_ARG = /\b(?:el|button|menuButton)\(\s*(?:[^,\n;]*,\s*){2}(?:"([^"\n]*)"|`([^`\n]*)`)|(?:\.(?:className\s*=|classList\.(?:add|toggle)\(|setAttribute\(\s*"class",)|\bclassName:)\s*(?:"([^"\n]*)"|`([^`\n]*)`)|\b(?:class|cls)=(?:"([^"\n]*)"|\{`([^`\n]*)`\})/g;

/** Class names the card and overlay sources write. Dynamic parts (`${kind}`) are not visible here. */
function classesWrittenIn(dir: string): Set<string> {
  const out = new Set<string>();
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".ts") && !file.endsWith(".tsx")) continue;
    const text = readFileSync(join(dir, file), "utf-8");
    for (const m of text.matchAll(CLASS_ARG)) {
      const raw = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6] ?? "";
      for (const token of raw.replace(/\$\{[^}]*\}/g, " ").split(/\s+/)) {
        if (/^[a-z][a-z0-9-]*$/.test(token)) out.add(token);
      }
    }
  }
  return out;
}

/** True when a selector's subject is this class: `.name` or a descendant ending in `.name`, never `.name.other` or `.name:hover`. */
function selectorStylesClass(selector: string, name: string): boolean {
  return selector === `.${name}` || selector.endsWith(` .${name}`);
}

/**
 * Classes the card and overlay sources write that have no rule of their own in CARD_CSS. Each is a JS-only hook:
 * a button action name (the button carries the shared `.btn` base), a modifier on a `.card`, or an element whose
 * writer sets its style inline (`kata-exam-unreadable`, `pin-exam-dot`). Content and container classes have their
 * own rules, so they are not listed here.
 */
const JS_ONLY_CLASSES: readonly string[] = [
  "back", "cancel", "concept-delete", "concept-ignore", "concept-undo", "focus-confirm",
  "kata-exam-unreadable", "list-picker-cancel", "pin-exam-dot", "list-picker-new", "open-in-panel", "open-panel", "page-changed",
  "quiz", "scan", "scan-again", "show-in-panel", "summary", "turn-off", "turn-on",
];

/** Properties a hover rule may not change, because the layout would shift. */
const LAYOUT_PROPS = /^(width|height|min-width|min-height|max-width|max-height|margin(-[a-z]+)?|border|border-width|border-(top|right|bottom|left)(-width)?)$/;

/** Colour token pairs (text or icon colour, background) that must reach 4.5:1. */
const PAIRS: Array<[string, string]> = [
  ["color-text", "color-bg"],
  ["color-text", "color-surface"],
  ["color-text-muted", "color-bg"],
  ["color-text-muted", "color-surface"],
  ["color-accent-text", "color-accent"],
  ["color-text", "color-known-tint"],
  ["color-text", "color-new-tint"],
  ["color-text", "color-learning-tint"],
  ["color-known", "color-bg"],
  ["color-accent-text", "color-known"],
  ["color-known", "color-surface"],
  ["color-learning", "color-bg"],
  ["color-new", "color-bg"],
  ["color-error", "color-bg"],
  ["color-error", "color-error-bg"],
  ["color-warning", "color-bg"],
  ["color-warning", "color-warning-bg"],
  ["color-learning", "color-learning-tint"],
  ["color-accent", "color-bg"],
];

/** Colour values of the first rule with this exact selector list entry. */
function tokensOf(selector: string): Map<string, string> {
  const rule = RULES.find((r) => r.selectors.includes(selector));
  if (!rule) throw new Error(`no rule for ${selector}`);
  const out = new Map<string, string>();
  for (const [name, value] of rule.decls) {
    if (name.startsWith("--color-") && /^#[0-9a-fA-F]{6}$/.test(value)) out.set(name, value);
  }
  return out;
}

function channel(hex: string, at: number): number {
  const c = parseInt(hex.slice(at, at + 2), 16) / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  return 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Stylesheet sources that must read tokens from tokens.ts and never define one of their own. */
const TOKEN_CONSUMER_SOURCES = ["panelCss.ts", "cardCss.ts"].map((file) => join(__dirname, "../src/ui", file));

describe("shared design tokens", () => {
  it("defines every token group, the z-index vars and the Web Awesome theme mapping in TOKENS_CSS", () => {
    const groups = [/--color-bg:/, /--color-accent:/, /--color-error-bg:/, /--space-1:/, /--radius:/, /--font-size:/, /--z-float:/, /--z-card:/, /--z-menu:/, /--wa-color-surface-default:/, /--wa-focus-ring-color:/];
    for (const group of groups) expect(TOKENS_CSS, group.source).toMatch(group);
  });

  it("keeps every colour token defined in tokens.ts, not in a stylesheet that imports it", () => {
    for (const source of TOKEN_CONSUMER_SOURCES) {
      expect(readFileSync(source, "utf-8"), source).not.toMatch(/--(color|space|radius|z)-[a-z0-9-]*\s*:/);
    }
  });
});

describe("panel and card stylesheets", () => {
  it("export the prototype class rules without the dev bar or sample page", () => {
    const css = PANEL_CSS + CARD_CSS;
    for (const name of PROTOTYPE_CLASSES) {
      expect(css, `.${name}`).toMatch(new RegExp(`\\.${name}(?![\\w-])`));
    }
    expect(css).not.toMatch(/\.dev\b|\.drawer|\.browser|#pageHost|\.stage\b/);
  });

  it("gives every class the card and overlay sources write a rule in CARD_CSS, unless it is listed as JS-only", () => {
    // Each folder must yield classes, so a scanner regression cannot pass by finding nothing.
    const perFolder = [CARD_DIR, OVERLAY_DIR].map((dir) => classesWrittenIn(dir));
    for (const found of perFolder) expect(found.size).toBeGreaterThan(0);
    const written = new Set(perFolder.flatMap((found) => [...found]));
    const unstyled = [...written]
      .filter((name) => !CARD_RULES.some((r) => r.selectors.some((s) => selectorStylesClass(s, name))))
      .sort();
    expect(unstyled).toEqual([...JS_ONLY_CLASSES].sort());
  });

  it("sets 36px minimum height and width on every interactive control", () => {
    for (const target of REQUIRED_TARGETS) {
      // Card rules are scoped to the overlay roots, so a target matches bare or as a scoped descendant.
      // The root rule of a scoped `*` also names the target; the sized rule is the one that declares min-height.
      const rule = RULES.find((r) => r.decls.has("min-height") && r.selectors.some((s) => s === target || s.endsWith(` ${target}`)));
      expect(rule, target).toBeDefined();
      expect(rule?.decls.get("min-height"), target).toBe("36px");
      expect(rule?.decls.get("min-width"), target).toBe("36px");
    }
    for (const rule of RULES) {
      if (!rule.selectors.some((s) => INTERACTIVE.test(lastCompound(s)))) continue;
      // A rule that sets no size (colour, hover or state rules) inherits the base size.
      if (!SIZE_PROPS.some((prop) => rule.decls.has(prop))) continue;
      for (const prop of ["min-height", "min-width"]) {
        const value = rule.decls.get(prop);
        expect(value, `${prop} missing in ${rule.selectors.join(", ")}`).toBeDefined();
        expect(value, `${prop} in ${rule.selectors.join(", ")}`).toMatch(/^(\d+)px$/);
        expect(parseInt(value, 10), `${prop} in ${rule.selectors.join(", ")}`).toBeGreaterThanOrEqual(36);
      }
    }
  });

  it("keeps hover rules free of size, margin and border-width changes", () => {
    for (const rule of RULES) {
      if (!rule.selectors.some((s) => s.includes(":hover"))) continue;
      for (const prop of rule.decls.keys()) {
        expect(prop, rule.selectors.join(", ")).not.toMatch(LAYOUT_PROPS);
      }
    }
  });

  it("reaches 4.5:1 for every text and background token pair in light and dark", () => {
    // The system-dark tokens sit in the prefers-color-scheme block, not in :root[data-theme="dark"].
    for (const theme of [":root", ':root:not([data-theme="light"])', ':root[data-theme="dark"]']) {
      const tokens = tokensOf(theme);
      for (const [fg, bg] of PAIRS) {
        const a = tokens.get(`--${fg}`);
        const b = tokens.get(`--${bg}`);
        expect(a, `${theme} --${fg}`).toBeDefined();
        expect(b, `${theme} --${bg}`).toBeDefined();
        expect(contrast(a ?? "", b ?? ""), `${theme} ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe("CARD_CSS host isolation", () => {
  it("leaves no bare *, :root, .btn or .row selector that would reach host page elements", () => {
    const selectors = CARD_RULES.flatMap((rule) => rule.selectors);
    for (const bare of ["*", ":root", ".btn", ".row", ".note", ".muted", ".error"]) {
      expect(selectors, bare).not.toContain(bare);
    }
  });

  it("gives every overlay root a kata- prefix so no host page class of the same name matches it", () => {
    for (const root of OVERLAY_ROOTS) {
      expect(root, root).toMatch(/^\.kata-[a-z][a-z0-9-]*$/);
    }
  });

  it("scopes the base rules to the card and to the overlays appended to the page body", () => {
    const selectors = CARD_RULES.flatMap((rule) => rule.selectors);
    for (const root of OVERLAY_ROOTS) {
      expect(selectors, root).toContain(`${root} .btn`);
      expect(selectors, root).toContain(`${root} *`);
    }
  });

  it("leaves no selector unscoped outside the page-element allow-list", () => {
    const rootClasses = [...OVERLAY_ROOTS, ...TOKEN_ONLY_ROOTS].map((root) => root.slice(1));
    const offenders: string[] = [];
    for (const rule of CARD_RULES) {
      for (const selector of rule.selectors) {
        if (/^[0-9%]/.test(selector)) continue; // @keyframes step, not a selector
        const first = selector.split(/[\s>+~]+/)[0];
        const cls = first.match(/^\.([a-z][a-z0-9-]*)/);
        if (cls && (rootClasses.includes(cls[1]) || PAGE_ELEMENT_CLASSES.includes(cls[1]))) continue;
        offenders.push(selector);
      }
    }
    expect(offenders).toEqual([]);
  });
});
