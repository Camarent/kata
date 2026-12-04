import { CARD_RULES_CSS } from "./cardCss";
import { STATUS_RULES_CSS } from "./panelCss";
import { SHARED_RULES_CSS } from "./sharedCss";
import { TOKENS_CSS } from "./tokens";

/**
 * Stylesheet for the overlay shadow root. The shadow root already isolates the rules, so no
 * selector is prefixed or scoped. Tokens use the :host scope in place of :root.
 */
export const OVERLAY_CSS = TOKENS_CSS.replaceAll(":root", ":host") + SHARED_RULES_CSS + STATUS_RULES_CSS + CARD_RULES_CSS;
