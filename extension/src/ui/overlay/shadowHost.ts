import { render, type ComponentChild } from "preact";
import { OVERLAY_CSS } from "../overlayCss";

/** One open shadow root on a host element in the page, rendered by Preact. */
export interface ShadowHost {
  readonly host: HTMLElement;
  readonly shadow: ShadowRoot;
  mount(vnode: ComponentChild): void;
}

/**
 * Creates a host element with an open shadow root, appends it to the page body and applies the
 * overlay stylesheet. Adopted sheets are used where the browser has them; otherwise a style
 * element goes inside the shadow root. No style element is added to document.head.
 */
export function createShadowHost(doc: Document, id: string): ShadowHost {
  const host = doc.createElement("div");
  host.id = id;
  const shadow = host.attachShadow({ mode: "open" });
  applyOverlayStyle(doc, shadow);
  doc.body.append(host);
  return {
    host,
    shadow,
    mount(vnode: ComponentChild): void {
      render(vnode, shadow);
    },
  };
}

function applyOverlayStyle(doc: Document, shadow: ShadowRoot): void {
  if (typeof CSSStyleSheet === "function" && "adoptedStyleSheets" in shadow) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(OVERLAY_CSS);
    shadow.adoptedStyleSheets = [sheet];
    return;
  }
  const style = doc.createElement("style");
  style.textContent = OVERLAY_CSS;
  shadow.append(style);
}
