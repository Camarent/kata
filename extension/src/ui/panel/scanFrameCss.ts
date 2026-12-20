/**
 * Scan-results frame styles: the frame that holds the Scan page and the topic groups. Colours come from
 * the theme tokens (tokens.ts), so the frame follows dark and light the same way the float screens do. The panel stylesheet joins this string in panelCss.
 */

export const SCAN_FRAME_CSS = `
.scan-results { box-sizing: border-box; width: 100%; padding: var(--space-2) 0; color: var(--color-text); font-family: var(--font-body); }
`;
