import { afterEach, describe, expect, it, vi } from "vitest";
import { mountCardHost } from "../src/cardHost";
import { queryDeep } from "./helpers/shadow";
import { TEXT_CARD_SUMMARY } from "../src/ui/strings";

const NEEDS_SCAN_TEXT = TEXT_CARD_SUMMARY[3];
const PAGE_SUMMARY = "The page explains katas.";

const scanReply = {
  ok: true,
  data: { blocks: [{ skipped: false, concepts: [{ state: "new" }, { state: "new" }, { state: "new" }] }] },
};

/** Lets the awaited scan and summary replies run; fake timers do not stop promise jobs. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};
const press = (selector: string): void => (queryDeep(document, selector) as HTMLButtonElement | null)?.click();

/** A runtime whose scan returns concepts and whose summary request returns the page summary. */
const runtimeFake = () =>
  vi.fn((message: { type: string }) => {
    if (message.type === "panel:scanConcepts") return Promise.resolve(scanReply);
    if (message.type === "panel:requestSummary") return Promise.resolve({ ok: true, data: { summary: PAGE_SUMMARY } });
    return Promise.resolve({ ok: true, data: null });
  });

describe("summary after a scan", () => {
  let cleanup: (() => void) | undefined;
  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
  });

  it("after a scan the summary shows the ready state, not the scan-first text", async () => {
    const sendMessage = runtimeFake();
    const cards = mountCardHost(document, { sendMessage: sendMessage as never }, {});
    cleanup = () => cards.dispose();
    cards.open();
    press(".scan");
    await flush();
    cards.open();
    press(".summary");
    await flush();
    expect(queryDeep(document, ".card-summary .needs-scan")).toBeNull();
    expect(queryDeep(document, ".card-summary")?.textContent).toContain(PAGE_SUMMARY);
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "panel:requestSummary" }));
  });

  it("the summary card's cross closes the card and runs the collapse the main card cross runs", async () => {
    const sendMessage = runtimeFake();
    const onCollapse = vi.fn();
    const cards = mountCardHost(document, { sendMessage: sendMessage as never }, { onCollapse });
    cleanup = () => cards.dispose();
    cards.open();
    press(".scan");
    await flush();
    cards.open();
    press(".summary");
    await flush();
    expect(queryDeep(document, ".card-summary")).not.toBeNull();
    press(".card-summary .x");
    expect(queryDeep(document, ".card-summary")).toBeNull();
    expect(onCollapse).toHaveBeenCalledTimes(1);
  });

  it("before any scan the summary shows the scan-first empty state and requests no summary", async () => {
    const sendMessage = runtimeFake();
    const cards = mountCardHost(document, { sendMessage: sendMessage as never }, {});
    cleanup = () => cards.dispose();
    cards.open();
    press(".summary");
    await flush();
    expect(queryDeep(document, ".card-summary .needs-scan")?.textContent).toBe(NEEDS_SCAN_TEXT);
    expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "panel:requestSummary" }));
  });
});
