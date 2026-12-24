import { describe, expect, it } from "vitest";
import { handleContentMessage } from "../src/content";
import { NEAR_EMPTY_CHARS, pageRefusal } from "../src/pageCheck";

const WEB = "https://example.test/article";
const LONG_TEXT = "x".repeat(NEAR_EMPTY_CHARS);

describe("pageRefusal", () => {
  it("returns no refusal for a normal web page", () => {
    const refusal = pageRefusal({ url: WEB, contentType: "text/html" }, { responseStatus: 200 }, [LONG_TEXT]);
    expect(refusal).toBeUndefined();
  });

  it("refuses a PDF document", () => {
    const refusal = pageRefusal({ url: WEB, contentType: "application/pdf" }, undefined, [LONG_TEXT]);
    expect(refusal).toBe("pdf");
  });

  it("refuses an error page when the response status is 400 or higher", () => {
    const notFound = pageRefusal({ url: WEB, contentType: "text/html" }, { responseStatus: 404 }, [LONG_TEXT]);
    const badRequest = pageRefusal({ url: WEB, contentType: "text/html" }, { responseStatus: 400 }, [LONG_TEXT]);
    expect(notFound).toBe("error_page");
    expect(badRequest).toBe("error_page");
  });

  it("does not refuse a page whose status is 399 or whose status is missing or 0", () => {
    const redirect = pageRefusal({ url: WEB, contentType: "text/html" }, { responseStatus: 399 }, [LONG_TEXT]);
    const missing = pageRefusal({ url: WEB, contentType: "text/html" }, {}, [LONG_TEXT]);
    const zero = pageRefusal({ url: WEB, contentType: "text/html" }, { responseStatus: 0 }, [LONG_TEXT]);
    const noTiming = pageRefusal({ url: WEB, contentType: "text/html" }, undefined, [LONG_TEXT]);
    expect(redirect).toBeUndefined();
    expect(missing).toBeUndefined();
    expect(zero).toBeUndefined();
    expect(noTiming).toBeUndefined();
  });

  it("refuses a near-empty page when the block texts together are shorter than 100 characters", () => {
    const refusal = pageRefusal({ url: WEB, contentType: "text/html" }, undefined, ["short", "text"]);
    expect(refusal).toBe("near_empty");
  });

  it("accepts a page whose block texts together reach exactly 100 characters", () => {
    const halves = [LONG_TEXT.slice(0, 50), LONG_TEXT.slice(50)];
    const refusal = pageRefusal({ url: WEB, contentType: "text/html" }, undefined, halves);
    expect(refusal).toBeUndefined();
  });

  it("refuses a page that is not a web page as browser_page", () => {
    const refusal = pageRefusal({ url: "chrome://settings/", contentType: "text/html" }, undefined, [LONG_TEXT]);
    expect(refusal).toBe("browser_page");
  });
});

describe("scan reply", () => {
  it("carries the url and title of the document beside its blocks", () => {
    document.title = "Example article";
    document.body.innerHTML = `<p>${LONG_TEXT}</p>`;
    const response = handleContentMessage({ type: "scan" }, document);
    expect(response?.url).toBe(document.URL);
    expect(response?.title).toBe("Example article");
    expect(response?.blocks.length).toBeGreaterThan(0);
  });

  it("has no refusal field for a normal page", () => {
    document.body.innerHTML = `<p>${LONG_TEXT}</p>`;
    const response = handleContentMessage({ type: "scan" }, document);
    expect("refusal" in (response ?? {})).toBe(false);
  });

  it("carries the near_empty refusal for a short page on an implicit scan", () => {
    document.body.innerHTML = "<p>short text</p>";
    const response = handleContentMessage({ type: "scan" }, document);
    expect(response?.refusal).toBe("near_empty");
  });

  it("lifts only the near_empty refusal for an explicit scan of a short page", () => {
    document.body.innerHTML = "<p>short text</p>";
    const response = handleContentMessage({ type: "scan", explicit: true }, document);
    expect(response?.blocks.length).toBeGreaterThan(0);
    expect("refusal" in (response ?? {})).toBe(false);
  });
});
