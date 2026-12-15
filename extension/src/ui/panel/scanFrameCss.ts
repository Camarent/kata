/**
 * Scan-results frame styles: the frame that holds the Scan page, the Knowledge summary segment and
 * the topic groups. Colours come from the theme tokens (tokens.ts), so the frame follows dark and
 * light the same way the float screens do. The panel stylesheet joins this string in panelCss.
 */

export const SCAN_FRAME_CSS = `
.scan-results { box-sizing: border-box; width: 100%; color: var(--color-text); background: var(--color-bg); font-family: var(--font-body); }
.scan-results .summary-segment { margin-top: var(--space-3); padding-top: var(--space-2); border-top: 1px solid var(--color-border); color: var(--color-text); background: var(--color-bg); }
.scan-strip-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.scan-strip-row > button:first-of-type { margin-left: auto; }
`;
