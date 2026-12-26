/**
 * Panel header and tab label rules for a 390 px panel. The header is one flex row that does not wrap (at 360 px and below it wraps):
 * the app name, the connection status, the Focus mode button, the exam mode switch and the Settings
 * button share one 36 px control height and one header text size. Tab labels take the xs text size and each tab is as wide as its label (flex-basis auto: .tabs .tab beats the equal-width flex 1 of wa-tab), so four labels keep an 8 px gap to the highlight edge at 390 px even in a wide system font such as DejaVu Sans.
 * Colours and sizes come from tokens.ts only. panelCss.ts is the base; the css hub joins this string
 * after it so these rules win on the same selectors.
 */

export const HEADER_CSS = `
.panel-head { flex-wrap: nowrap; align-items: center; gap: var(--space-0-5); padding-inline: var(--space-1-5); }
.panel-head wa-button::part(base), .panel-head .connind { min-height: 36px; min-width: 36px; font-size: var(--font-size-small); border-radius: var(--radius); }
.panel-head .connind { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding-inline: var(--space-1); }
/* Header buttons keep a narrow side padding, so the Focus mode and Settings buttons leave room for the status text. */
.panel-head wa-button::part(base) { padding-inline: var(--space-1-5); }
/* At 360 px and below the Focus button, exam switch and Settings do not fit one row: wrap so Settings stays in the panel. */
@media (max-width: 360px) { .panel-head { flex-wrap: wrap; } }
/* Below 420 px the app name is visually hidden, not removed: it stays for screen readers and the connection status keeps its full text in the row. */
@media (max-width: 419px) { .panel-head .app-name { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; } }
.panel-head wa-button.open-settings::part(base) { min-height: 36px; font-size: var(--font-size-small); border-radius: var(--radius); }
.panel-head wa-switch.exam-mode-switch { min-height: 36px; font-size: var(--font-size-small); }
.tabs .tab, .tabs wa-tab::part(base) { font-size: var(--font-size-xs); }
.tabs .tab { flex: 1 1 auto; }
`;
