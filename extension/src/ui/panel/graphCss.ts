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
.graph-concepts, .graph-orphans { list-style: none; margin: 0; padding: 0; }
.graph-concept { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1) var(--space-1-5); margin: 0 0 var(--space-1); }
.graph-concept .nm { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
.graph-state { display: inline-block; width: 0.6em; height: 0.6em; border-radius: 50%; border: 1px solid var(--color-text-muted); }
.graph-state[data-state="learning"] { background: var(--color-text-muted); }
.graph-state[data-state="known"] { background: var(--color-text); }
.graph-detail { flex: 1 1 100%; padding-left: var(--space-2); }
.graph-error { color: var(--color-danger, var(--color-text)); }
.graph-more { margin-top: var(--space-1); }
.graph-counts { margin: 0 0 var(--space-1); }
.graph-learn, .graph-add-list { margin: 0 0 var(--space-1); }
.graph-concept .graph-add-list { margin: 0; }
.graph-picker { flex: 1 1 100%; }
.graph-picker[hidden] { display: none; }
.graph-added { margin: var(--space-1) 0 0; }
`;
