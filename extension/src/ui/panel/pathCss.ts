/** Styles of the course outline and lessons sections: lesson rows, title fields, move and remove buttons, check lines. Tokens only, no hex. */
export const PATH_CSS = `
section.path-outline, section.path-lessons, .lesson-check { display: flex; flex-direction: column; gap: var(--space-2); }
.path-outline-rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--space-2); }
.path-lesson-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.path-lesson-title { display: flex; flex-direction: column; gap: var(--space-1); flex: 1 1 auto; min-width: 0; }
.path-concepts { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: var(--space-1); color: var(--color-text-muted); font-size: var(--font-size-small); }
.path-outline-note, .path-outline-notice { margin: 0; color: var(--color-text-muted); }
.path-error { margin: 0; color: var(--color-error); }
.path-outline-actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
section.path-outline .btn, section.path-lessons .btn, .lesson-check .btn { min-height: var(--touch-min); min-width: var(--touch-min); }
`;
