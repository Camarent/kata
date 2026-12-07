import { CARD_RULES_CSS } from "./cardCss";
import { STATUS_RULES_CSS } from "./panelCss";
import { SHARED_RULES_CSS } from "./sharedCss";
import { TOKENS_CSS } from "./tokens";

/**
 * The main card and its screens are drawn in the card host's flow; they sit fixed at the bottom-left
 * so an opened card is on screen and clear of the pin's bottom-right mini-menu, which opens above the
 * pin. The page-changed prompt is a separate box and keeps its own placement.
 */
const CARD_PLACEMENT_CSS = ".card-main, .card-scan, .card-summary, .focus-confirm { position: fixed; left: 20px; bottom: 20px; z-index: var(--z-menu); }";

/**
 * Stylesheet for the overlay shadow root. The shadow root already isolates the rules, so no
 * selector is prefixed or scoped. Tokens use the :host scope in place of :root.
 */
export const OVERLAY_CSS =
  TOKENS_CSS.replaceAll(":root", ":host") + SHARED_RULES_CSS + STATUS_RULES_CSS + CARD_RULES_CSS + CARD_PLACEMENT_CSS;
