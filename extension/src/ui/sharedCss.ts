/**
 * Base rules shared by the side panel and the page overlay: the box reset, the button family,
 * icon and row helpers, muted notes, the banner family and the scan strip. Both stylesheets include
 * this one string so the two surfaces read the same controls and the same strip; each sheet adds
 * its own rules after it.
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
.state-button { display: inline-flex; align-items: center; justify-content: center; min-width: 36px; min-height: 36px; padding: 0; background: var(--color-bg); }
.state-button .state-icon { width: var(--icon); height: var(--icon); fill: none; stroke: currentColor; stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round; }
.state-button.state-new { color: var(--color-new); }
.state-button.state-learning { color: var(--color-learning); }
.state-button.state-known { color: var(--color-known); }
.state-button[aria-pressed="true"] { box-shadow: inset 0 0 0 2px currentColor; }
.state-button.state-new[aria-pressed="true"] { background: var(--color-new-tint); }
.state-button.state-learning[aria-pressed="true"] { background: var(--color-learning-tint); }
.state-button.state-known[aria-pressed="true"] { background: var(--color-known-tint); }
/* State colours, defined once for the card and the panel: New grey, Learning yellow, Known green. The state
   tint fills a chip, count, badge, highlight or Web Awesome loud chip; the solid colour marks text, dots and outlines. */
.sg { --wa-color-fill-loud: var(--color-new-tint); --wa-color-border-loud: var(--color-new); }
.sg.known { --wa-color-fill-loud: var(--color-known-tint); --wa-color-border-loud: var(--color-known); }
.sg.learning { --wa-color-fill-loud: var(--color-learning-tint); --wa-color-border-loud: var(--color-learning); }
.sg.new { --wa-color-fill-loud: var(--color-new-tint); --wa-color-border-loud: var(--color-new); }
.mc.known { color: var(--color-known); }
.mc.learning { color: var(--color-learning); }
.mc.new { color: var(--color-new); }
.banner { border-radius: var(--radius); padding: var(--space-2) var(--gutter); font-size: var(--font-size-small); margin-bottom: var(--space-3); border: 1px solid var(--color-border); background: var(--color-surface); }
.banner.ok { background: var(--color-known-tint); border-color: var(--color-known); }
.banner.warn { background: var(--color-warning-bg); color: var(--color-warning); border-color: var(--color-warning); }
.banner.err { background: var(--color-error-bg); color: var(--color-error); border-color: var(--color-error); }
.banner.err::before, .banner.warn::before { content: "!"; display: inline-flex; align-items: center; justify-content: center; flex: none; width: var(--space-4); height: var(--space-4); margin-right: var(--space-1-5); border-radius: 50%; background: currentColor; color: var(--color-bg); font-size: var(--font-size-xs); font-weight: 600; }
/* The scan strip, its failed-chunk rows and its buttons: shared so the card's empty and error strips and the panel's strip read the same. */
.scan-strip-wrap { display: flex; flex-direction: column; gap: var(--gap); }
.scan-strip { display: flex; flex-direction: column; gap: var(--space-1); padding: var(--space-2) var(--space-2-5); border: 1px solid var(--color-border); border-radius: var(--radius); background: var(--color-surface); color: var(--color-text); font-size: var(--font-size-small); }
.scan-strip-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--gap); }
.scan-strip-row > button:first-of-type { margin-left: auto; }
.scan-strip-state { font-weight: 600; }
.scan-strip-chunk, .scan-strip-model { color: var(--color-text-muted); font-size: var(--font-size-xs); }
.scan-progress { display: block; width: 100%; height: var(--space-2); margin-bottom: var(--space-2); --indicator-color: var(--color-accent); --track-color: var(--color-border); }
.scan-stop, .scan-retry-scan, .scan-retry-failed, .scan-retry, .scan-open-settings { min-height: var(--touch-min); min-width: var(--touch-min); }
.scan-failed-count { margin: 0; color: var(--color-error); font-size: var(--font-size-small); }
.scan-failed { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: var(--space-1); }
.scan-failed-chunk { display: flex; flex-wrap: wrap; align-items: center; gap: var(--gap); }
.scan-failed-reason { color: var(--color-error); overflow-wrap: anywhere; }
.choice.right { border-color: var(--color-known); background: var(--color-known-tint); }
.count[data-state="new"] { background: var(--color-new-tint); }
.count[data-state="learning"] { background: var(--color-learning-tint); }
.count[data-state="known"] { background: var(--color-known-tint); }
.state-chip[data-state="new"] { background: var(--color-new-tint); }
.state-chip[data-state="learning"] { background: var(--color-learning-tint); }
.state-chip[data-state="known"] { background: var(--color-known-tint); }
.status-dot[data-state="new"] { background: var(--color-new); }
.status-dot[data-state="learning"] { background: var(--color-learning); }
.status-dot[data-state="known"] { background: var(--color-known); }
.block[data-bstate="known"]:hover, .block[data-bstate="known"]:focus-within { outline-color: var(--color-known); }
.block[data-bstate="learning"]:hover, .block[data-bstate="learning"]:focus-within { outline-color: var(--color-learning); outline-style: dashed; }
.block[data-bstate="new"]:hover, .block[data-bstate="new"]:focus-within { outline-color: var(--color-new); outline-style: dotted; }
.badge.known { background: var(--color-known-tint); border-color: var(--color-known); }
.badge.learning { background: var(--color-learning-tint); border-color: var(--color-learning); }
.badge.new { background: var(--color-new-tint); border-color: var(--color-new); }
.hl[data-state="known"] { background: var(--color-known-tint); text-decoration-color: var(--color-known); }
.hl[data-state="learning"] { background: var(--color-learning-tint); text-decoration-color: var(--color-learning); text-decoration-style: dashed; }
.hl[data-state="new"] { background: var(--color-new-tint); text-decoration-color: var(--color-new); text-decoration-style: dotted; }
.note { font-size: var(--font-size-small); color: var(--color-text-muted); }
`;
