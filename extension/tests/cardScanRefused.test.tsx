import { afterEach, describe, expect, it, vi } from "vitest";
import { mountCardHost } from "../src/cardHost";
import { pinScanState } from "../src/content";
import { refusalText } from "../src/ui/failureMessages";
import { queryDeep } from "./helpers/shadow";

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};
const press = (selector: string): void => (queryDeep(document, selector) as HTMLButtonElement | null)?.click();

/** A runtime whose scan answers `scanReply`; other messages get an empty ok reply. */
const runtimeWith = (scanReply: Promise<unknown>) =>
  vi.fn((message: { type: string }) => {
    if (message.type === "panel:scanConcepts") return scanReply;
    return Promise.resolve({ ok: true, data: null });
  });

describe("scan card: refused page, stopped scan, all-unmarked scan", () => {
  let cleanup: (() => void) | undefined;
  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
  });

  it("C1: a refused page shows the same reason text as the panel", async () => {
    const sendMessage = runtimeWith(
      Promise.resolve({ ok: true, data: { error: "page cannot be scanned: pdf", code: "pdf" } }),
    );
    const cards = mountCardHost(document, { sendMessage: sendMessage as never }, {});
    cleanup = () => cards.dispose();
    cards.open();
    press(".scan");
    await flush();
    expect(queryDeep(document, ".card-scan .status.refused")?.textContent).toBe(refusalText("pdf"));
    expect(queryDeep(document, ".card-scan .banner.err")).toBeNull();
  });

  it("C2: a stopped scan (cancelled reply) returns the card to its start state with no error", async () => {
    let answer: (value: unknown) => void = () => undefined;
    const pending = new Promise<unknown>((resolve) => {
      answer = resolve;
    });
    const sendMessage = runtimeWith(pending);
    const cards = mountCardHost(document, { sendMessage: sendMessage as never }, {});
    cleanup = () => cards.dispose();
    cards.open();
    press(".scan");
    await flush();
    answer({ ok: true, data: { error: "scan cancelled", cancelled: true } });
    await flush();
    expect(queryDeep(document, ".card-scan")).toBeNull();
    expect(queryDeep(document, ".banner.err")).toBeNull();
  });

  it("C3: a scan whose concepts are all unmarked counts them as new, not as an empty page", async () => {
    const reply = {
      ok: true,
      data: {
        blocks: [{ skipped: false, concepts: [{ state: "new" }, { state: "new" }] }],
        chunks: [{ state: "done" }],
      },
    };
    const sendMessage = runtimeWith(Promise.resolve(reply));
    const onPageInfo = vi.fn();
    const cards = mountCardHost(document, { sendMessage: sendMessage as never }, { onPageInfo });
    cleanup = () => cards.dispose();
    cards.open();
    press(".scan");
    await flush();
    expect(queryDeep(document, ".card-scan .status.done")?.textContent).toContain("2");
    expect(queryDeep(document, ".card-scan .scan-strip-wrap")).toBeNull();
    expect(onPageInfo).toHaveBeenLastCalledWith(expect.objectContaining({ newCount: 2 }));
  });

  it("C4: pinScanState maps a refused page to the failed pin state", () => {
    expect(pinScanState({ kind: "refused", refusal: "near_empty" })).toEqual({ status: "failed" });
  });
});
