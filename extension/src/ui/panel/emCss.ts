/**
 * Exam mode screen styles: proposal rows, the result screen and the exam result entry form.
 * Colours and spacing come from the tokens in tokens.ts only. The css hub joins EM_CSS with the
 * other panel styles.
 */

export const EM_CSS = `
.em-proposal { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-2); }
.em-proposal .em-prop-name { flex: 1; }
.em-proposal .em-prop-aka { flex-basis: 100%; font-size: var(--font-size-xs); }
.em-proposal .em-prop-sep { color: var(--color-border); margin: 0 var(--space-1); }
.em-proposal .em-prop-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.em-proposal .state { display: inline-block; border: 1px solid var(--color-border); border-radius: 10px; padding: 0 var(--space-2); font-size: var(--font-size-xs); white-space: nowrap; }
.em-result-passfail { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); }
.em-proposals wa-button, .em-result-save, .exam-entry .save-result, .exam-entry .cancel { border: 1px solid var(--color-border); }
`;
