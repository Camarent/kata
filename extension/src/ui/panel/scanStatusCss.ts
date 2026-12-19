/**
 * Scan status styles: the status slot above the Scan page, the scan strip (state, chunk count, model,
 * progress), the failed-chunk list, the jobs line, the failure details and the scan page hint. Every value
 * is a theme or space token, so dark and light come from tokens.ts. The panel stylesheet joins this string
 * in panelCss.
 */

export const SCAN_STATUS_CSS = `
.scan-status-slot { margin: 0 0 var(--space-2); }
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
.jobs-line { margin: 0 0 var(--space-2); color: var(--color-text-muted); font-size: var(--font-size-small); }
.jobs-open { min-height: var(--touch-min); min-width: var(--touch-min); padding: 0 var(--space-1); border: 0; background: none; color: var(--color-accent); font: inherit; text-decoration: underline; cursor: pointer; }
.scan-failed-details { margin: var(--space-1) 0 0; color: var(--color-text-muted); font-size: var(--font-size-xs); }
.scan-failed-details summary { cursor: pointer; }
.scan-failed-details pre { margin: var(--space-1) 0 0; padding: var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius); background: var(--color-surface); color: var(--color-text); font-size: var(--font-size-xs); white-space: pre-wrap; overflow-wrap: anywhere; }
.scan-page-hint { display: block; margin: var(--space-1) 0 0; color: var(--color-text-muted); font-size: var(--font-size-xs); }
.btn.primary.scan-page { font-weight: 600; border-color: var(--color-accent); }
.banner.err::before, .banner.warn::before { content: "!"; display: inline-flex; align-items: center; justify-content: center; flex: none; width: var(--space-4); height: var(--space-4); margin-right: var(--space-1-5); border-radius: 50%; background: currentColor; color: var(--color-bg); font-size: var(--font-size-xs); font-weight: 600; }
`;
