// @ts-nocheck
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PANEL_CSS, PANEL_RULES_CSS } from "../src/ui/panelCss";
import { SHARED_RULES_CSS } from "../src/ui/sharedCss";
import { COURSE_CSS } from "../src/ui/panel/courseCss";
import { EM_CSS } from "../src/ui/panel/emCss";
import { GRAPH_VIEW_CSS } from "../src/ui/panel/graphCss";
import { HEADER_CSS } from "../src/ui/panel/headerCss";
import { REVIEW_CSS } from "../src/ui/panel/reviewCss";
import { SCAN_FRAME_CSS } from "../src/ui/panel/scanFrameCss";
import { SCAN_STATUS_CSS } from "../src/ui/panel/scanStatusCss";
import { SCAN_ROWS_CSS } from "../src/ui/panel/scanRowsCss";
import { SETTINGS_CSS } from "../src/ui/panel/settingsCss";
import { TRACKS_CSS } from "../src/ui/panel/tracksCss";
import { OVERLAY_CSS } from "../src/ui/overlayCss";
import { CARD_RULES_CSS, PAGE_RULES_CSS } from "../src/ui/cardCss";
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
    const selectors = m[1]
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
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

const OVERLAY_RULES = parseRules(OVERLAY_CSS);
const RULES = [
  ...parseRules(PANEL_CSS),
  ...OVERLAY_RULES,
  ...parseRules(PAGE_RULES_CSS),
];

/** Source folders are resolved from this test file, so the test does not depend on the working directory. */
const CARD_DIR = join(__dirname, "../src/ui/card");
const OVERLAY_DIR = join(__dirname, "../src/ui/overlay");

/** Selectors that are controls: a rule naming one may not set a min size below 36px. */
const INTERACTIVE =
  /\.(btn|tab|connind|pinbtn|drag|x|choice|thead|rname|kata-image-pin)(?![\w-])|(^|[\s>+~])(input|select|textarea)(?![\w-])/;

/** The compound a selector styles: `.thead .tn` styles `.tn`, `.rrow .rname` styles `.rname`. */
function lastCompound(selector: string): string {
  return selector.split(/[\s>+~]+/).pop() ?? "";
}

/** A size as px: a literal kept as written, a `var(--token)` resolved from the token sheet, undefined kept. */
function sizePx(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const token = /^var\((--[\w-]+)\)$/.exec(value);
  if (!token) return value;
  const declared = new RegExp(`${token[1]}:\\s*([^;]+);`).exec(TOKENS_CSS);
  return declared?.[1]?.trim() ?? value;
}

/** Properties that give a rule a size; a sized control rule must carry a 36px minimum itself. */
const SIZE_PROPS = ["width", "height", "min-width", "min-height"];

/** Bare control selectors that must carry a 36px minimum height and width. */
const REQUIRED_TARGETS = [
  ".btn",
  ".tab",
  ".connind",
  ".pinbtn",
  ".drag",
  ".x",
  ".choice",
  ".thead",
  ".rrow .rname",
  ".kata-image-pin",
];

/** Class names of the approved prototype stylesheet, minus the dev bar, drawer and sample page. */
const PROTOTYPE_CLASSES =
  "alert badge banner bar bicon block btn card card-item check chev choice cloud cnt confirm connind count counts danger def dot down drag err field fig flash hl ico indent known learning ln mc mcs mixed muted new nm note ok on open panel-head path pinbtn pincount pinwrap primary right rname row rows rrow rvsearch seg sel selwrap sg shell sico small space stack sync tab tabs tag thead title tn tnode topic tree up warn wrong x"
    .split(" ")
    .filter((n) => n !== "shell");

/**
 * The class argument of `el(tag, text, "classes")`, `button(label, onClick, "classes")`,
 * `menuButton(doc, label, "classes")`, a `.className = "classes"` assignment a Preact `className: "classes"` prop or `class="classes"` attribute, a `.classList.add("classes")`
 * or `.setAttribute("class", "classes")` call. Quoted or template text, one literal per call.
 */
const CLASS_ARG =
  /\b(?:el|button|menuButton)\(\s*(?:[^,\n;]*,\s*){2}(?:"([^"\n]*)"|`([^`\n]*)`)|(?:\.(?:className\s*=|classList\.(?:add|toggle)\(|setAttribute\(\s*"class",)|\bclassName:)\s*(?:"([^"\n]*)"|`([^`\n]*)`)|\b(?:class|cls)=(?:"([^"\n]*)"|\{`([^`\n]*)`\})/g;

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
 * Classes the card and overlay sources write that have no rule of their own in OVERLAY_CSS. Each is a JS-only hook:
 * a button action name or the `primary` modifier (the button carries the shared `.btn` base and its rules), a modifier on a `.card`, or an element whose
 * writer sets its style inline (`pin-exam-dot`). Content and container classes have their
 * own rules, so they are not listed here.
 */
const JS_ONLY_CLASSES: readonly string[] = [
  "assistant",
  "back",
  "calibrate-no",
  "calibrate-start",
  "calibrate-yes",
  "cancel",
  "concept-delete",
  "concept-ignore",
  "list-picker-cancel",
  "pin-exam-dot",
  "list-picker-new",
  "open-in-panel",
  "open-panel",
  "page-changed",
  "primary",
  "quiz",
  "retry",
  "scan",
  "scan-again",
  "show-in-panel",
  "stop",
  "summary",
  "turn-off",
  "turn-on",
];

/**
 * Container roots the overlay writers set on their wrapper element. Each is a root with no rule of its own in
 * OVERLAY_CSS: its children carry the styling. They are kept apart from JS_ONLY_CLASSES so the unstyled-class check
 * still flags every other class that lacks a rule.
 */
const ROOT_CLASSES: readonly string[] = ["kata-quiz-pin"];

/** Properties a hover rule may not change, because the layout would shift. */
const LAYOUT_PROPS =
  /^(width|height|min-width|min-height|max-width|max-height|margin(-[a-z]+)?|border|border-width|border-(top|right|bottom|left)(-width)?)$/;

/** Highlight spans, their topic classes and the block wrapper: none may add a border, margin or padding, so the text does not move. */
const HIGHLIGHT_SELECTOR = /\.(hl|kata-known|kata-new|block)(?![\w-])/;

/** Box properties that would change the size or position of a highlighted word. */
const BOX_PROPS =
  /^(border|border-width|border-(top|right|bottom|left)(-width)?|margin(-[a-z]+)?|padding(-[a-z]+)?)$/;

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
    if (name.startsWith("--color-") && /^#[0-9a-fA-F]{6}$/.test(value))
      out.set(name, value);
  }
  return out;
}

function channel(hex: string, at: number): number {
  const c = parseInt(hex.slice(at, at + 2), 16) / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  return (
    0.2126 * channel(hex, 1) +
    0.7152 * channel(hex, 3) +
    0.0722 * channel(hex, 5)
  );
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Stylesheet sources that must read tokens from tokens.ts and never define one of their own. */
const TOKEN_CONSUMER_SOURCES = ["panelCss.ts", "cardCss.ts"].map((file) =>
  join(__dirname, "../src/ui", file),
);

describe("shared design tokens", () => {
  it("defines every token group, the z-index vars and the Web Awesome theme mapping in TOKENS_CSS", () => {
    const groups = [
      /--color-bg:/,
      /--color-accent:/,
      /--color-error-bg:/,
      /--space-1:/,
      /--radius:/,
      /--font-size:/,
      /--z-float:/,
      /--z-card:/,
      /--z-menu:/,
      /--wa-color-surface-default:/,
      /--wa-focus-ring-color:/,
    ];
    for (const group of groups) expect(TOKENS_CSS, group.source).toMatch(group);
  });

  it("gives the panel and the overlay one TOKENS_CSS, the overlay with :host in place of :root", () => {
    expect(PANEL_CSS.startsWith(TOKENS_CSS), "PANEL_CSS").toBe(true);
    expect(OVERLAY_CSS, "OVERLAY_CSS").not.toContain(":root");
    expect(OVERLAY_CSS, "OVERLAY_CSS").toContain(':host([data-theme="dark"])');
  });

  it("keeps every colour token defined in tokens.ts, not in a stylesheet that imports it", () => {
    for (const source of TOKEN_CONSUMER_SOURCES) {
      expect(readFileSync(source, "utf-8"), source).not.toMatch(
        /--(color|space|radius|z)-[a-z0-9-]*\s*:/,
      );
    }
  });
});

describe("panel and card stylesheets", () => {
  it("defines the state tints once in sharedCss: no panel or card stylesheet names a state tint token", () => {
    const tint = /--color-(new|learning|known)-tint\b/;
    const ownStyles = [
      PANEL_RULES_CSS,
      HEADER_CSS,
      SCAN_FRAME_CSS,
      SCAN_STATUS_CSS,
      SCAN_ROWS_CSS,
      REVIEW_CSS,
      SETTINGS_CSS,
      TRACKS_CSS,
      COURSE_CSS,
      EM_CSS,
      GRAPH_VIEW_CSS,
      CARD_RULES_CSS,
      PAGE_RULES_CSS,
    ];
    for (const css of ownStyles) expect(css).not.toMatch(tint);
    expect(SHARED_RULES_CSS).toMatch(tint);
  });

  it("drops the scan row rules: no scan-results rule styles an rrow or also-known element", () => {
    expect(SCAN_ROWS_CSS).not.toMatch(/\.rrow\b/);
    expect(SCAN_ROWS_CSS).not.toMatch(/\.also-known\b/);
  });

  it("narrows the track create inputs to 20rem, the reference form width", () => {
    expect(PANEL_CSS).toContain(".track-create input { max-width: 20rem; }");
  });

  it("wires each per-screen panel stylesheet into PANEL_CSS, in full", () => {
    const sources = {
      HEADER_CSS,
      SCAN_FRAME_CSS,
      SCAN_STATUS_CSS,
      SCAN_ROWS_CSS,
      REVIEW_CSS,
      SETTINGS_CSS,
      TRACKS_CSS,
      COURSE_CSS,
      EM_CSS,
    };
    for (const [name, source] of Object.entries(sources))
      expect(PANEL_CSS, name).toContain(source);
  });

  it("gives every scan status class a rule in SCAN_STATUS_CSS", () => {
    const classes = [
      "scan-status-slot",
      "jobs-line",
      "jobs-open",
      "scan-failed-details",
      "scan-page-hint",
    ];
    for (const name of classes)
      expect(SCAN_STATUS_CSS, `.${name}`).toMatch(
        new RegExp(`\\.${name}(?![\\w-])`),
      );
    expect(SCAN_STATUS_CSS).toMatch(/\.btn\.primary\.scan-page\s*\{/);
  });

  it("gives every strip and banner class a rule once, in SHARED_RULES_CSS, so the card and the panel draw the same strip", () => {
    const classes = [
      "scan-strip",
      "scan-strip-wrap",
      "scan-strip-row",
      "scan-strip-state",
      "scan-strip-chunk",
      "scan-strip-model",
      "scan-progress",
      "scan-failed",
      "scan-failed-chunk",
      "scan-failed-count",
      "scan-failed-reason",
      "scan-retry",
      "scan-stop",
      "banner",
    ];
    for (const name of classes)
      expect(SHARED_RULES_CSS, `.${name}`).toMatch(
        new RegExp(`\\.${name}(?![\\w-])`),
      );
    // The strip rules live in the shared sheet only, not duplicated in the panel's scan status sheet.
    for (const name of classes)
      expect(SCAN_STATUS_CSS, `.${name}`).not.toMatch(
        new RegExp(`\\.${name}(?![\\w-])`),
      );
    const strip = parseRules(SHARED_RULES_CSS).find((r) =>
      r.selectors.includes(".scan-strip-row"),
    );
    expect(strip?.decls.get("display"), ".scan-strip-row").toBe("flex");
    expect(strip?.decls.get("align-items"), ".scan-strip-row").toBe("center");
    expect(SHARED_RULES_CSS).toMatch(/\.banner\.err::before/);
    expect(SHARED_RULES_CSS).toMatch(/\.banner\.warn::before/);
    expect(SHARED_RULES_CSS).toMatch(/\.banner\.err\s*\{/);
  });

  it("writes no literal colour or px size in SCAN_STATUS_CSS: lengths are tokens, only 0 and 1px borders", () => {
    expect(SCAN_STATUS_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(SCAN_STATUS_CSS).not.toMatch(/rgb\(|hsl\(/);
    // A media query breakpoint cannot read a var(), so its px prelude is exempt; declarations are checked.
    const declarations = SCAN_STATUS_CSS.replace(/@media[^{]*/g, "");
    expect(declarations).not.toMatch(/(?<![\w-])(?!0px|1px)\d+(\.\d+)?px/);
  });

  it("writes no literal colour in the shared strip and banner rules, and no px size but 0 and 1px borders there", () => {
    const stripAndBanner = SHARED_RULES_CSS.split("/* The scan strip")[1] ?? "";
    expect(stripAndBanner).not.toBe("");
    expect(SHARED_RULES_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(SHARED_RULES_CSS).not.toMatch(/rgb\(|hsl\(/);
    expect(stripAndBanner).not.toMatch(/(?<![\w-])(?!0px|1px)\d+(\.\d+)?px/);
    // The banner base predates the strip block; check it with the strip rules.
    const bannerBase = SHARED_RULES_CSS.match(/\.banner \{[^}]*\}/)?.[0] ?? "";
    expect(bannerBase).not.toMatch(
      /#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(|(?<![\w-])(?!0px|1px)\d+(\.\d+)?px/,
    );
  });

  it("gives the panel and the banner the one gutter token for horizontal padding", () => {
    const padding = (selector: string): string | undefined =>
      parseRules(PANEL_CSS)
        .find((r) => r.selectors.includes(selector))
        ?.decls.get("padding");
    expect(padding("#panel"), "#panel").toBe("var(--gutter)");
    expect(padding(".banner"), ".banner").toContain("var(--gutter)");
  });

  it("draws each banner dot in its banner colour token, never currentColor over the page background, so the ! reads against the dot", () => {
    const dots = parseRules(SHARED_RULES_CSS).filter(
      (r) =>
        r.selectors.some((s) => s.startsWith(".banner") && s.endsWith("::before")) &&
        r.decls.has("background"),
    );
    expect(dots.length).toBeGreaterThan(0);
    for (const rule of dots) {
      const background = rule.decls.get("background") ?? "";
      expect(background, rule.selectors.join(", ")).not.toBe("currentColor");
      expect(background, rule.selectors.join(", ")).toMatch(/^var\(--color-/);
      expect(
        background === "currentColor" && rule.decls.get("color") === "var(--color-bg)",
        rule.selectors.join(", "),
      ).toBe(false);
    }
  });

  it("export the prototype class rules without the dev bar or sample page", () => {
    const css = PANEL_CSS + OVERLAY_CSS + PAGE_RULES_CSS;
    for (const name of PROTOTYPE_CLASSES) {
      expect(css, `.${name}`).toMatch(new RegExp(`\\.${name}(?![\\w-])`));
    }
    expect(css).not.toMatch(/\.dev\b|\.drawer|\.browser|#pageHost|\.stage\b/);
  });

  it("gives every class the card and overlay sources write a rule in OVERLAY_CSS, unless it is listed as JS-only", () => {
    // Each folder must yield classes, so a scanner regression cannot pass by finding nothing.
    const perFolder = [CARD_DIR, OVERLAY_DIR].map((dir) =>
      classesWrittenIn(dir),
    );
    for (const found of perFolder) expect(found.size).toBeGreaterThan(0);
    const written = new Set(perFolder.flatMap((found) => [...found]));
    const unstyled = [...written]
      .filter((name) => !ROOT_CLASSES.includes(name))
      .filter(
        (name) =>
          !OVERLAY_RULES.some((r) =>
            r.selectors.some((s) => selectorStylesClass(s, name)),
          ),
      )
      .sort();
    expect(unstyled).toEqual([...JS_ONLY_CLASSES].sort());
  });

  it("sets 36px minimum height and width on every interactive control", () => {
    for (const target of REQUIRED_TARGETS) {
      // A target matches bare or as the last compound of a descendant selector.
      const rule = RULES.find(
        (r) =>
          r.decls.has("min-height") &&
          r.selectors.some((s) => s === target || s.endsWith(` ${target}`)),
      );
      expect(rule, target).toBeDefined();
      expect(sizePx(rule?.decls.get("min-height")), target).toBe("36px");
      expect(sizePx(rule?.decls.get("min-width")), target).toBe("36px");
    }
    for (const rule of RULES) {
      if (!rule.selectors.some((s) => INTERACTIVE.test(lastCompound(s))))
        continue;
      // A rule that sets no size (colour, hover or state rules) inherits the base size.
      if (!SIZE_PROPS.some((prop) => rule.decls.has(prop))) continue;
      for (const prop of ["min-height", "min-width"]) {
        const value = sizePx(rule.decls.get(prop));
        expect(
          value,
          `${prop} missing in ${rule.selectors.join(", ")}`,
        ).toBeDefined();
        expect(value, `${prop} in ${rule.selectors.join(", ")}`).toMatch(
          /^(\d+)px$/,
        );
        expect(
          parseInt(value, 10),
          `${prop} in ${rule.selectors.join(", ")}`,
        ).toBeGreaterThanOrEqual(36);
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

  it("keeps highlight spans, their topic classes and .block free of border-width, margin and padding", () => {
    for (const rule of RULES) {
      if (!rule.selectors.some((s) => HIGHLIGHT_SELECTOR.test(s))) continue;
      for (const prop of rule.decls.keys()) {
        expect(prop, rule.selectors.join(", ")).not.toMatch(BOX_PROPS);
      }
    }
  });

  it("reaches 4.5:1 for every text and background token pair in light and dark", () => {
    // The system-dark tokens sit in the prefers-color-scheme block, not in :root[data-theme="dark"].
    for (const theme of [
      ":root",
      ':root:not([data-theme="light"])',
      ':root[data-theme="dark"]',
    ]) {
      const tokens = tokensOf(theme);
      for (const [fg, bg] of PAIRS) {
        const a = tokens.get(`--${fg}`);
        const b = tokens.get(`--${bg}`);
        expect(a, `${theme} --${fg}`).toBeDefined();
        expect(b, `${theme} --${bg}`).toBeDefined();
        expect(
          contrast(a ?? "", b ?? ""),
          `${theme} ${fg} on ${bg}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("draws the course rows and the named lists without a list bullet", () => {
    for (const selector of [".course-list", ".lists-list"]) {
      const rule = RULES.find(
        (r) => r.selectors.includes(selector) && r.decls.has("list-style"),
      );
      expect(rule?.decls.get("list-style"), selector).toBe("none");
    }
  });

  it("lets a course preview concept row wrap, with the start select inside the row at 390", () => {
    const row = RULES.find((r) => r.selectors.includes(".course-concept"));
    expect(row?.decls.get("flex-wrap")).toBe("wrap");
    const select = RULES.find((r) =>
      r.selectors.includes(".course-concept .start-select"),
    );
    expect(select?.decls.get("max-width")).toBe("100%");
    expect(select?.decls.get("min-width")).toBe("0");
  });

  it("sets the host text colour so headings and labels in the shadow root are not near-black", () => {
    const host = parseRules(CARD_RULES_CSS).find((r) =>
      r.selectors.includes(":host"),
    );
    expect(host?.decls.get("color")).toBe("var(--color-text)");
  });

  it("keeps the joke close button inline in the header row with a 36px target, and the joke text at the card text size", () => {
    const close = parseRules(CARD_RULES_CSS).find((r) =>
      r.selectors.includes(".joke-cloud .x"),
    );
    expect(close?.decls.get("position")).toBeUndefined();
    expect(close?.decls.get("min-height")).toBe("36px");
    expect(close?.decls.get("min-width")).toBe("36px");
    const joke = parseRules(CARD_RULES_CSS).find((r) =>
      r.selectors.includes(".joke-cloud .joke"),
    );
    expect(joke?.decls.get("font-size")).toBe("var(--font-size)");
  });

  it("draws the unreadable notice on the background token with no hex colour, and the popover caret for data-anchor word", () => {
    const notice = parseRules(CARD_RULES_CSS).find((r) =>
      r.selectors.includes(".kata-exam-unreadable"),
    );
    expect(notice?.decls.get("background")).toBe("var(--color-bg)");
    for (const value of notice?.decls.values() ?? [])
      expect(value).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    const caret = parseRules(CARD_RULES_CSS).find((r) =>
      r.selectors.includes('.kata-popover[data-anchor="word"]::before'),
    );
    expect(caret?.decls.get("background")).toBe("var(--color-bg)");
  });

  it("gives the collapsed pin handle the same background, border and shadow as the pin", () => {
    const rules = parseRules(CARD_RULES_CSS);
    const pin = rules.find((r) => r.selectors.includes(".pinwrap"));
    const handle = rules.find((r) => r.selectors.includes(".pinhandle"));
    for (const prop of ["background", "border", "box-shadow"])
      expect(handle?.decls.get(prop)).toBe(pin?.decls.get(prop));
  });

  it("gives the block menu and the image pin menu a background, a border, and a max height with its own scroll", () => {
    const menu = parseRules(CARD_RULES_CSS).find(
      (r) =>
        r.selectors.includes(".kata-block-menu") &&
        r.selectors.includes(".kata-image-pin-menu"),
    );
    expect(menu?.decls.get("background")).toBe("var(--color-bg)");
    expect(menu?.decls.get("border")).toMatch(/1px solid/);
    expect(menu?.decls.get("box-shadow")).toBe("var(--shadow)");
    expect(menu?.decls.get("overflow-y")).toBe("auto");
    expect(menu?.decls.get("max-height")).toMatch(/min\(/);
  });

  it("lets the word menu wrap its definition and source URLs and scroll in .hl-hover-menu, while .definition elsewhere stays nowrap", () => {
    const rules = parseRules(CARD_RULES_CSS);
    const wrap = rules.find((r) =>
      r.selectors.includes(".hl-hover-menu .definition"),
    );
    expect(wrap?.decls.get("white-space")).toBe("normal");
    expect(wrap?.decls.get("overflow-wrap")).toBe("anywhere");
    const refs = rules.find((r) =>
      r.selectors.includes(".hl-hover-menu .concept-tooltip-refs"),
    );
    expect(refs?.decls.get("white-space")).toBe("normal");
    expect(refs?.decls.get("overflow-wrap")).toBe("anywhere");
    const scroll = rules.find(
      (r) => r.selectors.includes(".hl-hover-menu") && r.decls.has("overflow-y"),
    );
    expect(scroll?.decls.get("overflow-y")).toBe("auto");
    const base = rules.find((r) => r.selectors.includes(".definition"));
    expect(base?.decls.get("white-space")).toBe("nowrap");
  });

  it("draws settings rows full width, left aligned, 36px tall, label in the text token on the panel background", () => {
    const row = RULES.find(
      (r) =>
        r.selectors.includes(".settings-row wa-button") && r.decls.has("width"),
    );
    expect(row?.decls.get("width")).toBe("100%");
    const label = RULES.find((r) =>
      r.selectors.includes(".settings-row wa-button::part(base)"),
    );
    expect(label?.decls.get("width")).toBe("100%");
    expect(label?.decls.get("justify-content")).toBe("flex-start");
    expect(label?.decls.get("text-align")).toBe("left");
    expect(label?.decls.get("min-height")).toBe("36px");
    expect(label?.decls.get("color")).toBe("var(--color-text)");
    // The row has no fill of its own, so its label sits on the panel body (--color-surface) in each theme.
    for (const theme of [
      ":root",
      ':root:not([data-theme="light"])',
      ':root[data-theme="dark"]',
    ]) {
      const tokens = tokensOf(theme);
      const fg = tokens.get("--color-text") ?? "";
      const bg = tokens.get("--color-surface") ?? "";
      expect(fg, `${theme} --color-text`).not.toBe("");
      expect(bg, `${theme} --color-surface`).not.toBe("");
      expect(
        contrast(fg, bg),
        `${theme} settings row label on --color-surface`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });
});
