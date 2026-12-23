import { afterEach, describe, expect, it, vi } from "vitest";
import { mountCardHost } from "../src/cardHost";
import { queryDeep } from "./helpers/shadow";
import { TEXT_CARD_SUMMARY } from "../src/ui/strings";

const NEEDS_SCAN_TEXT = TEXT_CARD_SUMMARY[3];
const PAGE_SUMMARY = "The page explains katas.";

/** Lets the awaited lookup and summary replies run; fake timers do not stop promise jobs. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
};
const press = (selector: string): void =>
  (queryDeep(document, selector) as HTMLButtonElement | null)?.click();

/** A runtime whose stored-scan lookup answers `stored` (or refuses with the given error). */
const runtimeFake = (
  lookup: { ok: true; data: boolean } | { ok: false; error: string },
) =>
  vi.fn((message: { type: string }) => {
    if (message.type === "panel:storedScan") return Promise.resolve(lookup);
    if (message.type === "panel:requestSummary")
      return Promise.resolve({ ok: true, data: { summary: PAGE_SUMMARY } });
    return Promise.resolve({ ok: true, data: null });
  });

describe("summary of a page with a stored scan", () => {
  let cleanup: (() => void) | undefined;
  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
  });

  it("a card that never scanned shows the summary when the page is stored", async () => {
    const sendMessage = runtimeFake({ ok: true, data: true });
    const cards = mountCardHost(
      document,
      { sendMessage: sendMessage as never },
      {},
    );
    cleanup = () => cards.dispose();
    cards.open();
    await flush();
    press(".summary");
    await flush();
    expect(queryDeep(document, ".card-summary .needs-scan")).toBeNull();
    expect(queryDeep(document, ".card-summary")?.textContent).toContain(
      PAGE_SUMMARY,
    );
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "panel:requestSummary" }),
    );
  });

  it("an unscanned page without a stored scan still says scan first and requests no summary", async () => {
    const sendMessage = runtimeFake({ ok: true, data: false });
    const cards = mountCardHost(
      document,
      { sendMessage: sendMessage as never },
      {},
    );
    cleanup = () => cards.dispose();
    cards.open();
    await flush();
    press(".summary");
    await flush();
    expect(queryDeep(document, ".card-summary .needs-scan")?.textContent).toBe(
      NEEDS_SCAN_TEXT,
    );
    expect(sendMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "panel:requestSummary" }),
    );
  });

  it("a failed stored-scan lookup shows the error, never scan first", async () => {
    const sendMessage = runtimeFake({ ok: false, error: "core down" });
    const cards = mountCardHost(
      document,
      { sendMessage: sendMessage as never },
      {},
    );
    cleanup = () => cards.dispose();
    cards.open();
    await flush();
    press(".summary");
    await flush();
    expect(queryDeep(document, ".card-summary .needs-scan")).toBeNull();
    expect(queryDeep(document, ".card-summary .error")).not.toBeNull();
    expect(sendMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "panel:requestSummary" }),
    );
  });

  it("a late stored-scan lookup does not replace the quiz card the user moved to", async () => {
    const pendingLookups: Array<(reply: unknown) => void> = [];
    const sendMessage = vi.fn((message: { type: string }) => {
      if (message.type === "panel:storedScan")
        return new Promise((resolve) => pendingLookups.push(resolve));
      return Promise.resolve({ ok: true, data: null });
    });
    const cards = mountCardHost(
      document,
      { sendMessage: sendMessage as never },
      {},
    );
    cleanup = () => cards.dispose();
    cards.open();
    await flush();
    press(".summary");
    press(".back");
    press(".quiz");
    await flush();
    for (const answer of pendingLookups) answer({ ok: true, data: false });
    await flush();
    expect(queryDeep(document, ".card-quiz")).not.toBeNull();
    expect(queryDeep(document, ".card-summary")).toBeNull();
    expect(queryDeep(document, ".card-main")).toBeNull();
  });

  it("the summary press shows the loading card at once, before the lookup answers", async () => {
    const sendMessage = vi.fn((message: { type: string }) => {
      if (message.type === "panel:storedScan")
        return new Promise(() => undefined);
      return Promise.resolve({ ok: true, data: null });
    });
    const cards = mountCardHost(
      document,
      { sendMessage: sendMessage as never },
      {},
    );
    cleanup = () => cards.dispose();
    cards.open();
    await flush();
    press(".summary");
    expect(queryDeep(document, ".card-summary .loading")).not.toBeNull();
  });

  it("the main card does not say no scan yet when the page has a stored scan", async () => {
    const sendMessage = runtimeFake({ ok: true, data: true });
    const cards = mountCardHost(
      document,
      { sendMessage: sendMessage as never },
      {},
    );
    cleanup = () => cards.dispose();
    cards.open();
    await flush();
    expect(queryDeep(document, ".card-main .no-scan")).toBeNull();
  });
});
