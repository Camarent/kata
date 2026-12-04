import { afterEach, describe, expect, it } from "vitest";
import { OVERLAY_HOST_ID, createShadowHost, overlayRoot, type ShadowHost } from "../src/ui/overlay/shadowHost";
import { hideExamUnreadable, showExamUnreadable } from "../src/ui/overlay/examModeUnreadable";
import { Hello } from "../src/ui/jsx/Hello";
import { queryAllDeep, queryDeep } from "./helpers/shadow";

describe("createShadowHost", () => {
  let overlay: ShadowHost | undefined;

  afterEach(() => {
    overlay?.host.remove();
    overlay = undefined;
  });

  it("renders the Preact text inside the shadow root, not in the page DOM", () => {
    overlay = createShadowHost(document, "kata-shadow-test");
    overlay.mount(<Hello name="Kata" />);
    expect(overlay.shadow.textContent).toBe("Hello, Kata");
    expect(document.querySelector("p")).toBeNull();
    expect(queryDeep(document, "p")?.textContent).toBe("Hello, Kata");
  });

  it("finds rendered elements through queryAllDeep and misses them with document.querySelector", () => {
    overlay = createShadowHost(document, "kata-shadow-test");
    overlay.mount(<Hello name="Kata" />);
    expect(queryAllDeep(document, "p")).toHaveLength(1);
    expect(document.querySelector("#kata-shadow-test p")).toBeNull();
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
