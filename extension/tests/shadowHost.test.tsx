import { afterEach, describe, expect, it } from "vitest";
import { createShadowHost, type ShadowHost } from "../src/ui/overlay/shadowHost";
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
