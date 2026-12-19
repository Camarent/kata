/**
 * Graph view styles: topic sections, points and contexts. Colours and spacing come from the theme tokens
 * the scan rows use (tokens.ts), so the graph follows dark and light the same way. The css hub joins this
 * string into the panel stylesheet.
 */

export const GRAPH_VIEW_CSS = `
.graph-view .graph-topic { margin-top: var(--space-2); }
.graph-view .graph-concept { display: block; overflow-wrap: anywhere; }
.graph-topic .graph-concept { margin-left: var(--space-2); }
.graph-view .graph-point { display: block; }
.graph-view .graph-point .graph-q { font-weight: 600; margin-right: var(--space-2); }
.graph-view .graph-ctx { color: var(--color-text-muted); font-size: 0.875rem; }
.graph-view .graph-ctx h4 { margin: 0; font-size: 0.875rem; font-weight: 600; }
`;
