/**
 * Scan-results row styles: the row wraps at the 390 px panel width, the row actions take the quiet
 * button style so the concept name reads first, and the state buttons come from stateMenu. Colours come from
 * the theme tokens (tokens.ts), so the rows follow dark and light the same way the frame does. The
 * css hub joins this string into the panel stylesheet.
 */

export const SCAN_ROWS_CSS = `
.scan-results .rrow { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.scan-results .rrow > .nm { flex: 1 1 8rem; }
.scan-results .rrow .btn { background: transparent; border-color: transparent; color: var(--color-text); font-weight: 400; box-shadow: none; }
.scan-results .rrow.has-aliases { flex-wrap: wrap; }
.scan-results button.scan-page { margin-bottom: var(--space-2); }
.scan-results .rrow .also-known { flex: 0 0 100%; overflow-wrap: anywhere; color: var(--color-text-muted); font-size: 0.875rem; }
`;
