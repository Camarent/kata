/**
 * Course screen styles: the generate form and the course preview. Colours and spacing come from the
 * tokens in tokens.ts; this file defines none. The css hub wires COURSE_CSS into panelCss.
 */

export const COURSE_CSS = `
.course-actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
.course-actions .btn { flex: 1 1 9rem; }
.course-generate .course-exam input:disabled { opacity: 0.6; }
.course-generate .course-title { display: flex; flex-direction: column; gap: var(--space-1); }
`;
