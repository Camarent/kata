/**
 * Design tokens shared by the panel and card stylesheets. The one place a colour, spacing, type,
 * z-index or Web Awesome theme value is defined: panelCss and cardCss import TOKENS_CSS and never
 * redefine a token.
 */

/** Colour, spacing, type, z-index and theme tokens: light by default, dark by system preference or data-theme. */
export const TOKENS_CSS = `
:root {
  color-scheme: light dark;
  --color-bg: #ffffff; --color-surface: #f5f6f8; --color-text: #1b1f24; --color-text-muted: #56606b;
  --color-border: #c9ced6; --color-accent: #1f5fbf; --color-accent-text: #ffffff; --color-focus: #0a5cd6;
  --color-known: #1d7a3c; --color-new: #56606b; --color-learning: #7d5f00;
  --color-known-tint: #d7f0df; --color-new-tint: #e4e7ec; --color-learning-tint: #fdf1b8;
  --color-error: #b3261e; --color-error-bg: #fdecea; --color-warning: #8a5a00; --color-warning-bg: #fff4e0;
  --space-0-5: 2px; --space-1: 4px; --space-1-5: 6px; --space-2: 8px; --space-2-5: 10px; --space-3: 12px;
  --space-4: 16px; --space-icon-inset: 34px; --radius: 6px;
  --focus-width: 3px; --focus-offset: 2px; --flash-ring: 2px;
  --touch-min: 36px; --font-body: system-ui, sans-serif; --font-size-xs: 12px; --font-size-small: 13px;
  --font-size-mid: 14px; --font-size: 15px; --font-size-md: 16px; --font-size-lg: 18px; --font-size-xl: 20px;
  --type-title-size: var(--font-size-lg); --type-title-weight: 600; --type-title-line: 1.25;
  --type-item-size: var(--font-size); --type-item-weight: 400; --type-item-line: 1.45;
  --type-small-size: var(--font-size-small); --type-small-weight: 400; --type-small-line: 1.4;
  --type-caption-size: var(--font-size-xs); --type-caption-weight: 400; --type-caption-line: 1.35;
  --duration: 150ms; --shadow: 0 6px 20px rgba(0,0,0,.18);
  --gap: var(--space-2); --gap-lg: var(--space-3); --gutter: var(--space-3); --icon: 20px;
  --z-float: 20; --z-card: 20; --z-menu: 60;
  --wa-color-surface-default: var(--color-bg); --wa-color-text-normal: var(--color-text);
  --wa-color-text-quiet: var(--color-text-muted); --wa-color-brand-fill-loud: var(--color-accent);
  --wa-color-brand-on-loud: var(--color-accent-text); --wa-color-danger-fill-loud: var(--color-error);
  --wa-color-neutral-border-normal: var(--color-border); --wa-focus-ring-color: var(--color-focus);
  --wa-border-radius-medium: var(--radius); --wa-font-family-body: var(--font-body);
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --color-bg: #15181c; --color-surface: #1f242b; --color-text: #e6e9ee; --color-text-muted: #a4adb8;
    --color-border: #3a424d; --color-accent: #7fb0ff; --color-accent-text: #0b1220; --color-focus: #9cc3ff;
    --color-known: #6fd38f; --color-new: #a4adb8; --color-learning: #f0d466;
    --color-known-tint: #1d3a28; --color-new-tint: #2a3038; --color-learning-tint: #4a3f12;
    --color-error: #ff8a80; --color-error-bg: #3a1716; --color-warning: #ffcc80; --color-warning-bg: #3a2a10;
    --shadow: 0 6px 20px rgba(0,0,0,.6);
  }
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --color-bg: #15181c; --color-surface: #1f242b; --color-text: #e6e9ee; --color-text-muted: #a4adb8;
  --color-border: #3a424d; --color-accent: #7fb0ff; --color-accent-text: #0b1220; --color-focus: #9cc3ff;
  --color-known: #6fd38f; --color-new: #a4adb8; --color-learning: #f0d466;
  --color-known-tint: #1d3a28; --color-new-tint: #2a3038; --color-learning-tint: #4a3f12;
  --color-error: #ff8a80; --color-error-bg: #3a1716; --color-warning: #ffcc80; --color-warning-bg: #3a2a10;
  --shadow: 0 6px 20px rgba(0,0,0,.6);
}
:root[data-theme="light"] { color-scheme: light; }
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 0ms !important; transition-duration: 0ms !important; }
}
`;
