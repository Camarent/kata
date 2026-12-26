/**
 * Graph view styles: topic sections, points and contexts. Colours and spacing come from the theme tokens
 * the scan rows use (tokens.ts), so the graph follows dark and light the same way. The css hub joins this
 * string into the panel stylesheet.
 */

export const GRAPH_VIEW_CSS = `
.graph-topic .graph-concept { margin-left: var(--space-2); }
.graph-points { list-style: none; margin: var(--space-1) 0 0; padding: 0; }
.graph-point { display: block; margin: 0 0 var(--space-1-5); }
.graph-point .graph-q { display: block; font-weight: 600; }
.graph-point .graph-a { display: block; color: var(--color-text-muted); }
`;
