import { render } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import { Hello } from "../src/ui/jsx/Hello";

describe("Preact JSX build", () => {
  let host: HTMLElement | undefined;

  afterEach(() => {
    if (host !== undefined) {
      render(null, host);
      host.remove();
      host = undefined;
    }
  });

  it("renders the Hello component text into the DOM", () => {
    host = document.createElement("div");
    document.body.append(host);
    render(<Hello name="Kata" />, host);
    expect(host.textContent).toBe("Hello, Kata");
  });
});
