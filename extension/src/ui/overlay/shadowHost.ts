import { render, type ComponentChild } from "preact";
import { OVERLAY_CSS } from "../overlayCss";
import type { Theme } from "../../settingsStore";
import { OWN_ELEMENT_ATTR } from "../../scanner";

/** One open shadow root on a host element in the page, rendered by Preact. */
export interface ShadowHost {
  readonly host: HTMLElement;
  readonly shadow: ShadowRoot;
  mount(vnode: ComponentChild): void;
}

/** The plugin theme per document; undefined means the page colour scheme decides. */
const themeByDoc = new WeakMap<Document, Theme | undefined>();

/** The host elements this module made per document, so a theme change reaches each of them. */
const hostsByDoc = new WeakMap<Document, Set<HTMLElement>>();

function hostsOf(doc: Document): Set<HTMLElement> {
  let hosts = hostsByDoc.get(doc);
  if (hosts === undefined) {
    hosts = new Set<HTMLElement>();
    hostsByDoc.set(doc, hosts);
  }
  return hosts;
}

/** Writes the plugin theme on one host as data-theme; the overlay tokens read it on :host. */
function applyTheme(host: HTMLElement, theme: Theme | undefined): void {
  if (theme === undefined) host.removeAttribute("data-theme");
  else host.setAttribute("data-theme", theme);
}

/**
 * Sets the plugin theme for every overlay host of the document, present and future: the card host
 * and the page overlay host both take data-theme, so the plugin setting wins over the page's colour
 * scheme. Undefined removes the attribute. Hosts that left the page are dropped from the record.
 */
export function setOverlayTheme(doc: Document, theme: Theme | undefined): void {
  themeByDoc.set(doc, theme);
  const hosts = hostsOf(doc);
  for (const host of hosts) {
    if (!host.isConnected) {
      hosts.delete(host);
      continue;
    }
    applyTheme(host, theme);
  }
}

/** Records a host of this module and gives it the document's current plugin theme. */
function adoptHost(doc: Document, host: HTMLElement): void {
  hostsOf(doc).add(host);
  applyTheme(host, themeByDoc.get(doc));
}

/**
 * Creates a host element with an open shadow root, appends it to the page body and applies the
 * overlay stylesheet. Adopted sheets are used where the browser has them; otherwise a style
 * element goes inside the shadow root. No style element is added to document.head.
 */
export function createShadowHost(doc: Document, id: string): ShadowHost {
  const host = doc.createElement("div");
  host.id = id;
  host.setAttribute(OWN_ELEMENT_ATTR, "");
  const shadow = host.attachShadow({ mode: "open" });
  applyOverlayStyle(doc, shadow);
  doc.body.append(host);
  adoptHost(doc, host);
  return { host, shadow, mount: mountIntoContainer(doc, shadow) };
}

/**
 * Mount function for a shadow root: Preact renders into one container div, appended after the
 * style on first mount. Rendering into the shadow root itself would let Preact drop the style.
 */
function mountIntoContainer(
  doc: Document,
  shadow: ShadowRoot,
): (vnode: ComponentChild) => void {
  let container: HTMLElement | undefined;
  return (vnode: ComponentChild): void => {
    if (container === undefined) {
      container = doc.createElement("div");
      shadow.append(container);
    }
    render(vnode, container);
  };
}

/** The overlay sheet per document: one adopted sheet is shared by every shadow root of that document. */
const sheetByDoc = new WeakMap<Document, CSSStyleSheet>();

function overlaySheet(doc: Document): CSSStyleSheet {
  const cached = sheetByDoc.get(doc);
  if (cached !== undefined) return cached;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(OVERLAY_CSS);
  sheetByDoc.set(doc, sheet);
  return sheet;
}

function applyOverlayStyle(doc: Document, shadow: ShadowRoot): void {
  if (typeof CSSStyleSheet === "function" && "adoptedStyleSheets" in shadow) {
    try {
      shadow.adoptedStyleSheets = [overlaySheet(doc)];
      return;
    } catch {
      // Firefox refuses a content script's constructed sheet on a page's shadow root: use a style element.
    }
  }
  const style = doc.createElement("style");
  style.textContent = OVERLAY_CSS;
  shadow.append(style);
}

/** Id of the one overlay host element a page carries; the page DOM holds only this element. */
export const OVERLAY_HOST_ID = "kata-overlay-host";

/**
 * The page's overlay shadow host: the element with OVERLAY_HOST_ID when the page has one, else a
 * new one created and appended to the body (an element with the id and no shadow root is replaced). Every overlay of the page renders inside this root.
 */
export function overlayRoot(doc: Document): ShadowHost {
  const existing = doc.getElementById(OVERLAY_HOST_ID);
  if (existing !== null && existing.shadowRoot !== null) {
    const shadow = existing.shadowRoot;
    adoptHost(doc, existing);
    return { host: existing, shadow, mount: mountIntoContainer(doc, shadow) };
  }
  // An element with the id but no shadow root cannot be reused: replace it, never duplicate the id.
  existing?.remove();
  return createShadowHost(doc, OVERLAY_HOST_ID);
}

/** A fresh mount container appended to the page's overlay shadow root; Preact renders into it. */
export function overlayMount(doc: Document): HTMLElement {
  const container = doc.createElement("div");
  overlayRoot(doc).shadow.append(container);
  return container;
}
