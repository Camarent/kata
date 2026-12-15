import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderFailureDetails } from "../src/ui/panel/failureDetails";
import { SCAN_STATUS_COPY } from "../src/ui/strings";

/** The clipboard is replaced with a fake so no real clipboard is written; afterEach puts the original back. */
describe("failure details", () => {
  let root: HTMLElement;
  let originalClipboard: PropertyDescriptor | undefined;
  let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
    originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });

  afterEach(() => {
    root.remove();
    if (originalClipboard === undefined) {
      Reflect.deleteProperty(navigator, "clipboard");
    } else {
      Object.defineProperty(navigator, "clipboard", originalClipboard);
    }
  });

  it("is a details element whose summary reads the details word", () => {
    root.append(renderFailureDetails("boom", {}));

    const details = root.querySelector("details.scan-failed-details");
    expect(details?.querySelector("summary")?.textContent).toBe(SCAN_STATUS_COPY.details);
  });

  it("shows the failure text and the job id, time and chunk lines in the pre", () => {
    root.append(renderFailureDetails("model timed out", { jobId: "job-7", time: "12:00", chunk: "3" }));

    const pre = root.querySelector("pre");
    expect(pre?.textContent).toBe("model timed out\nJob: job-7\nTime: 12:00\nChunk: 3");
  });

  it("omits the context lines that are not given", () => {
    root.append(renderFailureDetails("model timed out", { chunk: "3" }));

    expect(root.querySelector("pre")?.textContent).toBe("model timed out\nChunk: 3");
  });

  it("Copy writes the same body the pre shows to the clipboard and then reads Copied", async () => {
    root.append(renderFailureDetails("model timed out", { jobId: "job-7" }));
    const copy = root.querySelector("button");
    const pre = root.querySelector("pre");
    expect(copy?.textContent).toBe(SCAN_STATUS_COPY.copy);

    copy?.click();

    expect(writeText).toHaveBeenCalledWith(pre?.textContent);
    await vi.waitFor(() => {
      expect(copy?.textContent).toBe(SCAN_STATUS_COPY.copied);
    });
  });
});
