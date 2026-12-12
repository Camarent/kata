import type { ComponentChild } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OVERLAY_HOST_ID,
  createShadowHost,
  overlayRoot,
  setOverlayTheme,
  type ShadowHost,
} from "../src/ui/overlay/shadowHost";
import {
  hideExamUnreadable,
  showExamUnreadable,
} from "../src/ui/overlay/examModeUnreadable";
import { queryAllDeep, queryDeep } from "./helpers/shadow";

function Card(): ComponentChild {
  return <p>Hello, Kata</p>;
}

describe("createShadowHost", () => {
  let overlay: ShadowHost | undefined;
  let restoreShadowAdopted: (() => void) | undefined;

  afterEach(() => {
    overlay?.host.remove();
    overlay = undefined;
    restoreShadowAdopted?.();
    restoreShadowAdopted = undefined;
    vi.unstubAllGlobals();
  });

  /** Firefox path: the constructor exists but assigning adoptedStyleSheets on a shadow root throws. */
  function stubThrowingAdoptedSheets(): void {
    const original = Object.getOwnPropertyDescriptor(
      ShadowRoot.prototype,
      "adoptedStyleSheets",
    );
    class ConstructedSheet {
      replaceSync(_css: string): void {}
    }
    vi.stubGlobal("CSSStyleSheet", ConstructedSheet);
    Object.defineProperty(ShadowRoot.prototype, "adoptedStyleSheets", {
      configurable: true,
      get: (): CSSStyleSheet[] => [],
      set: (): void => {
        throw new Error("adoptedStyleSheets refused");
      },
    });
    restoreShadowAdopted = (): void => {
      if (original === undefined) {
        delete (ShadowRoot.prototype as Partial<ShadowRoot>).adoptedStyleSheets;
      } else {
        Object.defineProperty(ShadowRoot.prototype, "adoptedStyleSheets", original);
      }
    };
  }

  it("renders the Preact text inside the shadow root, not in the page DOM", () => {
    overlay = createShadowHost(document, "kata-shadow-test");
    overlay.mount(<p>Hello, Kata</p>);
    expect(overlay.shadow.textContent).toBe("Hello, Kata");
    expect(document.querySelector("p")).toBeNull();
    expect(queryDeep(document, "p")?.textContent).toBe("Hello, Kata");
  });

  it("finds rendered elements through queryAllDeep and misses them with document.querySelector", () => {
    overlay = createShadowHost(document, "kata-shadow-test");
    overlay.mount(<p>Hello, Kata</p>);
    expect(queryAllDeep(document, "p")).toHaveLength(1);
    expect(document.querySelector("#kata-shadow-test p")).toBeNull();
  });

  it("keeps the fallback style element in the shadow root after mount when adoptedStyleSheets is unavailable", () => {
    vi.stubGlobal("CSSStyleSheet", undefined);
    overlay = createShadowHost(document, "kata-shadow-test");
    overlay.mount(<Card />);
    expect(overlay.shadow.querySelector("style")).not.toBeNull();
    // Mount renders into a container div appended after the style, so the style stays put.
    expect(overlay.shadow.querySelector("style + div > p")?.textContent).toBe(
      "Hello, Kata",
    );
  });

  it("keeps the fallback style element in the shadow root after mount when the adoptedStyleSheets setter throws", () => {
    stubThrowingAdoptedSheets();
    overlay = createShadowHost(document, "kata-shadow-test");
    overlay.mount(<Card />);
    expect(overlay.shadow.querySelector("style")).not.toBeNull();
    expect(overlay.shadow.querySelector("style + div > p")?.textContent).toBe(
      "Hello, Kata",
    );
  });

  it("adds no style element to document.head", () => {
    const before = document.head.querySelectorAll("style").length;
    overlay = createShadowHost(document, "kata-shadow-test");
    expect(document.head.querySelectorAll("style")).toHaveLength(before);
  });
});

describe("overlayRoot", () => {
  afterEach(() => {
    document.getElementById(OVERLAY_HOST_ID)?.remove();
  });

  it("replaces an element with the host id but no shadow root, keeping one element with that id", () => {
    const plain = document.createElement("div");
    plain.id = OVERLAY_HOST_ID;
    document.body.append(plain);
    const root = overlayRoot(document);
    expect(document.querySelectorAll(`#${OVERLAY_HOST_ID}`)).toHaveLength(1);
    expect(root.host).not.toBe(plain);
    expect(root.host.shadowRoot).not.toBeNull();
  });
});

describe("setOverlayTheme", () => {
  const CARD_ID = "kata-theme-card-test";
  afterEach(() => {
    setOverlayTheme(document, undefined);
    document.getElementById(OVERLAY_HOST_ID)?.remove();
    document.getElementById(CARD_ID)?.remove();
  });

  it("sets and removes data-theme on the overlay host made before and the one made after", () => {
    const before = createShadowHost(document, CARD_ID);
    setOverlayTheme(document, "dark");
    const after = overlayRoot(document);
    expect(before.host.getAttribute("data-theme")).toBe("dark");
    expect(after.host.getAttribute("data-theme")).toBe("dark");
    setOverlayTheme(document, undefined);
    expect(before.host.hasAttribute("data-theme")).toBe(false);
    expect(after.host.hasAttribute("data-theme")).toBe(false);
  });
});

describe("hideExamUnreadable", () => {
  afterEach(() => {
    document.getElementById(OVERLAY_HOST_ID)?.remove();
  });

  it("leaves no empty container in the shadow root after repeated show and hide", () => {
    for (let i = 0; i < 3; i += 1) {
      showExamUnreadable(document);
      hideExamUnreadable(document);
    }
    const shadow = document.getElementById(OVERLAY_HOST_ID)?.shadowRoot;
    expect(shadow?.querySelectorAll("div")).toHaveLength(0);
  });
});
