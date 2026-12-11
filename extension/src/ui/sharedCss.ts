/**
 * Base rules shared by the side panel and the page overlay: the box reset, the button family,
 * icon and row helpers, and muted notes. Both stylesheets include this one string so the two
 * surfaces read the same controls; each sheet adds its own rules after it.
 */
export const SHARED_RULES_CSS = `
* { box-sizing: border-box; }
.muted { color: var(--color-text-muted); font-size: var(--font-size-small); }
.row { display: flex; gap: var(--space-2); align-items: center; flex-wrap: wrap; }
.row.space { justify-content: space-between; }
.btn, .tab {
  font: inherit; color: var(--color-text); background: var(--color-bg); border: 1px solid var(--color-border);
  border-radius: var(--radius); padding: var(--space-1-5) var(--space-3); min-height: 36px; min-width: 36px; max-width: 100%; cursor: pointer;
}
.btn.small { min-height: 36px; min-width: 36px; padding: var(--space-0-5) var(--space-2); font-size: var(--font-size-small); }
.btn:hover, .tab:hover { background: var(--color-surface); }
.btn.primary { background: var(--color-accent); color: var(--color-accent-text); border-color: var(--color-accent); }
.btn.primary:hover { filter: brightness(1.08); }
.btn.danger { color: var(--color-error); border-color: var(--color-error); }
.btn[aria-pressed="true"], .btn.on { background: var(--color-accent); color: var(--color-accent-text); border-color: var(--color-accent); }
.btn.s-known[aria-pressed="true"] { background: var(--color-known); border-color: var(--color-known); color: var(--color-accent-text); }
.btn.s-learning[aria-pressed="true"] { background: var(--color-learning-tint); color: var(--color-text); border-color: var(--color-learning); }
.btn.s-new[aria-pressed="true"] { background: var(--color-new-tint); color: var(--color-text); border-color: var(--color-new); }
.btn:disabled, select:disabled, input:disabled { opacity: .5; cursor: not-allowed; }
.btn.ib { display: inline-flex; align-items: center; justify-content: center; min-width: 36px; min-height: 36px; padding: 0; }
.btn.ib.s-known { color: var(--color-known); }
.btn.ib.s-learning { color: var(--color-learning); }
.btn.ib.s-new { color: var(--color-new); }
.btn.ib[aria-pressed="true"] { background: var(--color-surface); border-color: currentColor; box-shadow: inset 0 0 0 1px currentColor; }
.btn.ib.s-known[aria-pressed="true"] { background: var(--color-known-tint); }
.btn.ib.s-learning[aria-pressed="true"] { background: var(--color-learning-tint); }
.btn.ib.s-new[aria-pressed="true"] { background: var(--color-new-tint); }
.btn.ib.st-known { color: var(--color-known); }
.btn.ib.st-learning { color: var(--color-learning); }
.btn.ib.st-new { color: var(--color-new); }
.btn.ib.st-mixed { color: var(--color-accent); }
.ibgroup, .ibrow { display: inline-flex; align-items: center; gap: var(--space-1); flex-wrap: wrap; }
.ico { width: var(--icon); height: var(--icon); display: block; flex: none; }
.state-menu { display: inline-flex; align-items: center; gap: var(--space-1); flex-wrap: wrap; }
.state-button { display: inline-flex; align-items: center; justify-content: center; min-width: 36px; min-height: 36px; padding: 0; }
.state-button .state-icon { width: var(--icon); height: var(--icon); fill: none; stroke: currentColor; stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round; }
.state-button.state-new { color: var(--color-new); }
.state-button.state-learning { color: var(--color-learning); }
.state-button.state-known { color: var(--color-known); }
.state-button[aria-pressed="true"] { box-shadow: inset 0 0 0 2px currentColor; }
.note { font-size: var(--font-size-small); color: var(--color-text-muted); }
`;
