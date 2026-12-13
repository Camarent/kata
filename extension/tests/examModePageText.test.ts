import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPageTextLimiter, PAGE_TEXT_MAX_CHARS, pageTextOf } from "../src/examModePageText";

/** A password typed by the user: its value must never reach the page text. */
const PASSWORD_SENTINEL = "SENTINEL-PASSWORD-9f3a";

describe("pageTextOf", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("returns the visible text in one line, without markup", () => {
    document.body.innerHTML = "<h1>Title</h1>\n  <p>Some   <b>bold</b> words.</p>";
    expect(pageTextOf(document)).toBe("Title Some bold words.");
  });

  it("leaves out script, style, noscript and template text", () => {
    document.body.innerHTML =
      "<p>Visible</p><script>var hidden = 1;</script><style>.x{color:red}</style><noscript>NOSCRIPT</noscript><template>TEMPLATE</template>";
    expect(pageTextOf(document)).toBe("Visible");
  });

  it("never includes a password input value", () => {
    document.body.innerHTML = `<p>Log in</p><input type="password" value="${PASSWORD_SENTINEL}"><input type="text" value="${PASSWORD_SENTINEL}-text">`;
    const text = pageTextOf(document);
    expect(text).toBe("Log in");
    expect(text).not.toContain(PASSWORD_SENTINEL);
  });

  it("cuts the text at PAGE_TEXT_MAX_CHARS", () => {
    document.body.innerHTML = `<p>${"a".repeat(PAGE_TEXT_MAX_CHARS + 500)}</p>`;
    expect(pageTextOf(document)).toHaveLength(PAGE_TEXT_MAX_CHARS);
  });

  it("returns an empty string for a document without a body", () => {
    const empty = document.implementation.createHTMLDocument("empty");
    empty.documentElement.removeChild(empty.body);
    expect(pageTextOf(empty)).toBe("");
  });
});

describe("createPageTextLimiter", () => {
  let clock: number;
  beforeEach(() => {
    clock = 0;
  });

  it("allows one send per url in each 30 s window", () => {
    const limiter = createPageTextLimiter(() => clock);
    expect(limiter.allow("https://a.test/exam")).toBe(true);
    clock = 29_999;
    expect(limiter.allow("https://a.test/exam")).toBe(false);
    clock = 30_000;
    expect(limiter.allow("https://a.test/exam")).toBe(true);
  });

  it("keeps a separate window for each page url", () => {
    const limiter = createPageTextLimiter(() => clock);
    expect(limiter.allow("https://a.test/exam")).toBe(true);
    expect(limiter.allow("https://b.test/exam")).toBe(true);
    expect(limiter.allow("https://a.test/exam")).toBe(false);
  });
});
