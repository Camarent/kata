import { CARD_RULES_CSS } from "./cardCss";
import { STATUS_RULES_CSS } from "./panelCss";
import { SHARED_RULES_CSS } from "./sharedCss";
import { TOKENS_CSS } from "./tokens";

/**
 * Moves the tokens from the :root scope to the :host scope. A condition on :root becomes a functional
 * :host(...) because a bare :host takes no compound selector: :host[data-theme="dark"] matches nothing.
 * The data-theme attribute on the card host (cardHost.tsx) is what selects the dark or light tokens.
 */
function hostScope(css: string): string {
  return css
    .replaceAll(/:root\[([^\]]+)\]/g, ":host([$1])")
    .replaceAll(/:root:not\(\[([^\]]+)\]\)/g, ":host(:not([$1]))")
    .replaceAll(":root", ":host");
}

/**
 * Stylesheet for the overlay shadow root. The shadow root already isolates the rules, so no
 * selector is prefixed or scoped. Tokens use the :host scope in place of :root.
 */
export const OVERLAY_CSS =
  hostScope(TOKENS_CSS) + SHARED_RULES_CSS + STATUS_RULES_CSS + CARD_RULES_CSS;
