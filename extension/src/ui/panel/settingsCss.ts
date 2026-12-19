/**
 * Settings and account rules: the appearance choices read as one segment group with the chosen theme
 * filled, and the destructive buttons (Disconnect, Sign out, the sign-out confirm) show token red.
 * The Local model buttons wrap their label inside the panel width. Tokens only, no hex. The css hub joins this string into panelCss.
 */
export const SETTINGS_CSS = `
.settings-appearance .theme-choices wa-button::part(base) { color: var(--color-text); }
.settings-appearance .theme-choices wa-button[aria-pressed="true"]::part(base) { background: var(--color-accent); color: var(--color-accent-text); border-color: var(--color-accent); box-shadow: none; }
.local-model > button.btn { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
.btn.danger::part(base) { color: var(--color-error); border-color: var(--color-error); }
`;
