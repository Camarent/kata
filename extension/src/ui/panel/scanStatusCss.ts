/**
 * Scan status styles of the panel only: the status slot above the Scan page, the jobs line, the failure
 * details and the scan page hint. The scan strip, the failed-chunk rows and the banner family live in
 * sharedCss.ts, so the card and the panel draw them the same. Every value is a theme or space token,
 * so dark and light come from tokens.ts. The panel stylesheet joins this string in panelCss.
 */

export const SCAN_STATUS_CSS = `
.scan-status-slot { margin: 0 0 var(--space-2); }
.jobs-line { margin: 0 0 var(--space-2); color: var(--color-text-muted); font-size: var(--font-size-small); }
.jobs-open { min-height: var(--touch-min); min-width: var(--touch-min); padding: 0 var(--space-1); border: 0; background: none; color: var(--color-accent); font: inherit; text-decoration: underline; cursor: pointer; }
.scan-failed-details { margin: var(--space-1) 0 0; color: var(--color-text-muted); font-size: var(--font-size-xs); }
.scan-failed-details summary { cursor: pointer; }
.scan-failed-details pre { margin: var(--space-1) 0 0; padding: var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius); background: var(--color-surface); color: var(--color-text); font-size: var(--font-size-xs); white-space: pre-wrap; overflow-wrap: anywhere; }
.scan-page-hint { display: block; margin: var(--space-1) 0 0; color: var(--color-text-muted); font-size: var(--font-size-xs); }
.btn.primary.scan-page { font-weight: 600; border-color: var(--color-accent); white-space: nowrap; }
.scan-toolbar { flex-wrap: wrap; }
.scan-toolbar .sort-control { gap: var(--space-0-5); }
.scan-toolbar .sort-label { margin-right: 0; }
.scan-toolbar .sort-key, .scan-toolbar .sort-order { padding: 0 var(--space-1); }
/* Compact width only: Quiz me wraps first, so the sort row stays on the Scan page button's line and the row keeps its right edge. Desktop keeps the base order. */
@media (max-width: 37.5em) {
.scan-toolbar .scan-quiz { order: 1; }
.scan-toolbar .sort-row { margin-left: auto; }
}
`;
