/**
 * Review screen styles: the labelled search, the toolbar that wraps its buttons, the state marker on
 * each state filter, and the bordered topic cards. Colours and spacing come from the tokens in
 * tokens.ts; this file defines none. The css hub wires REVIEW_CSS into panelCss.
 */

export const REVIEW_CSS = `
.review-toolbar { display: flex; flex-wrap: wrap; align-items: flex-end; gap: var(--space-2); }
.review-search-field { display: flex; flex: 1 1 12rem; flex-direction: column; gap: var(--space-1); }
.review-search { min-height: var(--touch-min); }
.review-toolbar .filter-button { display: inline-flex; align-items: center; gap: var(--space-1); }
.review-toolbar .filter-button::before { content: ""; width: 10px; height: 10px; border: 1px solid currentColor; border-radius: 50%; }
.review-toolbar .filter-known::before { background: currentColor; }
.review-toolbar .filter-learning::before { border-style: dashed; }
.review-tree .review-area { margin-bottom: var(--space-2); padding: var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius); }
.review-toolbar .only-page { font-size: var(--font-size); }
`;
