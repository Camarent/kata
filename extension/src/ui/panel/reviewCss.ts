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
.review-row .evidence-toggle { min-height: var(--touch-min); }
.concept-evidence { margin: var(--space-1) 0 var(--space-2) var(--space-2); padding-left: var(--space-2); border-left: 2px solid var(--color-border); }
.concept-evidence .evidence-list { margin: 0; padding: 0; list-style: none; }
.concept-evidence .evidence-item { margin-bottom: var(--space-1); }
.concept-evidence .evidence-date { margin-right: var(--space-1); }
.concept-evidence .evidence-change { margin-left: var(--space-1); }
.concept-evidence .evidence-question, .concept-evidence .evidence-answer { margin: 0; }
.concept-evidence .evidence-retry { min-height: var(--touch-min); }
`;
