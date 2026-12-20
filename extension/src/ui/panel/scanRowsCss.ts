/**
 * Scan-results styles for the scan page button: it keeps a bottom margin inside the results section.
 * Colours come from the theme tokens (tokens.ts), so the rows follow dark and light the same way the
 * frame does. The css hub joins this string into the panel stylesheet.
 */

export const SCAN_ROWS_CSS = `
.scan-results button.scan-page { margin-bottom: var(--space-2); }
`;
