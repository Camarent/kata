// @ts-nocheck
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render } from "preact";
import { getBasePath } from "@awesome.me/webawesome/dist/webawesome.loader.js";
import { afterEach, describe, expect, it } from "vitest";
import type { JSX } from "preact";
import { mountPreact } from "../src/ui/jsx/mount";
import { loadWebAwesome } from "../src/ui/jsx/webAwesome";

/** `npm --prefix extension test` runs with the extension folder as cwd. */
const EXTENSION_DIR = process.cwd();

describe("Preact JSX build", () => {
  let host: HTMLElement | undefined;

  afterEach(() => {
    if (host !== undefined) {
      render(null, host);
      host.remove();
      host = undefined;
    }
  });

  it("renders JSX into the DOM", () => {
    host = document.createElement("div");
    document.body.append(host);
    render(<p>Hello, Kata</p>, host);
    expect(host.textContent).toBe("Hello, Kata");
  });
});

/** Test-only component: mountPreact needs a component with props to draw. */
function Greeting({ name }: { readonly name: string }): JSX.Element {
  return <p>Hello, {name}</p>;
}

describe("mountPreact", () => {
  const mounted: HTMLElement[] = [];

  afterEach(() => {
    for (const host of mounted.splice(0)) render(null, host);
  });

  it("returns a host element with the component rendered in it", () => {
    const host = mountPreact(Greeting, { name: "Kata" });
    mounted.push(host);
    expect(host.tagName).toBe("DIV");
    expect(host.textContent).toBe("Hello, Kata");
  });

  it("draws the new props when called again with them", () => {
    const first = mountPreact(Greeting, { name: "Kata" });
    mounted.push(first);
    const second = mountPreact(Greeting, { name: "Ada" });
    mounted.push(second);
    expect(second.textContent).toBe("Hello, Ada");
    expect(first.textContent).toBe("Hello, Kata");
  });
});

describe("Web Awesome loader", () => {
  it("sets the base path to the add-on URL the caller gives, under the Web Awesome folder", () => {
    loadWebAwesome((path) => `chrome-extension://kata-id/${path}`);
    expect(getBasePath()).toBe("chrome-extension://kata-id/webawesome");
  });

  it("webAwesome.ts names no https:// URL: assets come from the add-on, never a CDN", () => {
    const source = readFileSync(join(EXTENSION_DIR, "src/ui/jsx/webAwesome.ts"), "utf8");
    expect(source).not.toContain("https://");
  });
});
