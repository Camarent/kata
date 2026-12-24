import { describe, expect, it } from "vitest";
import { readPage } from "../src/pageRead";
import type { ChromeLike } from "../src/messages";

const PAGE_URL = "https://ex.test/lesson";
const TAB = 7;
const AWS_KEY = "AKIA" + "ABCDEFGH" + "IJKLMNOP";
const CLEAN_BLOCK = { id: "c1", text: "A plain sentence about transport." };
const SECRET_BLOCK = { id: "s1", text: `key ${AWS_KEY} here` };
const FILLER_WORD = "plain text ";

/** A block over the 4000-character scan window: `prefixChars` of plain text, a space, then the key and more text. */
function longSecretBlock(prefixChars: number): { id: string; text: string } {
  const prefix = FILLER_WORD.repeat(Math.ceil(prefixChars / FILLER_WORD.length)).slice(0, prefixChars);
  return { id: "s2", text: `${prefix} ${AWS_KEY} ${FILLER_WORD.repeat(40)}` };
}

/** A tabs API whose `scan` answers with `reply`; a rejected reply stands for a tab with no content script. */
function tabsAnswering(reply: () => Promise<unknown>): Pick<ChromeLike, "tabs"> {
  return {
    tabs: {
      sendMessage: (_tabId: number, message: { type: string }) =>
        message.type === "scan" ? reply() : Promise.resolve(undefined),
    },
  } as unknown as Pick<ChromeLike, "tabs">;
}

describe("readPage", () => {
  it("returns the address, title and blocks the page reports, with no secret count when none is found", async () => {
    const api = tabsAnswering(() =>
      Promise.resolve({
        url: PAGE_URL,
        title: "Lesson",
        blocks: [CLEAN_BLOCK],
      }),
    );
    expect(await readPage(api, TAB)).toEqual({
      kind: "ok",
      page: {
        url: PAGE_URL,
        title: "Lesson",
        blocks: [CLEAN_BLOCK],
        secretBlocks: 0,
      },
    });
  });

  it("leaves out a block with a secret and counts it", async () => {
    const api = tabsAnswering(() =>
      Promise.resolve({
        url: PAGE_URL,
        title: "Lesson",
        blocks: [CLEAN_BLOCK, SECRET_BLOCK, CLEAN_BLOCK],
      }),
    );
    const result = await readPage(api, TAB);
    expect(result).toEqual({
      kind: "ok",
      page: {
        url: PAGE_URL,
        title: "Lesson",
        blocks: [CLEAN_BLOCK, CLEAN_BLOCK],
        secretBlocks: 1,
      },
    });
  });

  it("leaves out a long block whose secret sits past the first 4000 characters and counts it", async () => {
    const longBlock = longSecretBlock(4100);
    expect(longBlock.text.length).toBeGreaterThan(4000);
    const api = tabsAnswering(() =>
      Promise.resolve({
        url: PAGE_URL,
        title: "Lesson",
        blocks: [CLEAN_BLOCK, longBlock],
      }),
    );
    const result = await readPage(api, TAB);
    expect(result).toEqual({
      kind: "ok",
      page: {
        url: PAGE_URL,
        title: "Lesson",
        blocks: [CLEAN_BLOCK],
        secretBlocks: 1,
      },
    });
  });

  it("leaves out a long block whose secret crosses the 4000-character boundary and counts it", async () => {
    const longBlock = longSecretBlock(3995);
    expect(longBlock.text.length).toBeGreaterThan(4000);
    const api = tabsAnswering(() =>
      Promise.resolve({
        url: PAGE_URL,
        title: "Lesson",
        blocks: [CLEAN_BLOCK, longBlock],
      }),
    );
    const result = await readPage(api, TAB);
    expect(result).toEqual({
      kind: "ok",
      page: {
        url: PAGE_URL,
        title: "Lesson",
        blocks: [CLEAN_BLOCK],
        secretBlocks: 1,
      },
    });
  });

  it("gives the refusal the page reports", async () => {
    const api = tabsAnswering(() =>
      Promise.resolve({
        url: PAGE_URL,
        title: "",
        blocks: [],
        refusal: "near_empty",
      }),
    );
    expect(await readPage(api, TAB)).toEqual({
      kind: "refused",
      refusal: "near_empty",
      url: PAGE_URL,
    });
  });

  it("refuses a tab with no content script as browser_page", async () => {
    const api = tabsAnswering(() => Promise.reject(new Error("Receiving end does not exist")));
    expect(await readPage(api, TAB)).toEqual({
      kind: "refused",
      refusal: "browser_page",
    });
  });

  it("refuses an address that is not a web page as browser_page", async () => {
    const api = tabsAnswering(() =>
      Promise.resolve({
        url: "chrome://extensions/",
        title: "",
        blocks: [CLEAN_BLOCK],
      }),
    );
    expect(await readPage(api, TAB)).toEqual({
      kind: "refused",
      refusal: "browser_page",
    });
  });

  it("refuses a reply with no blocks as browser_page", async () => {
    const api = tabsAnswering(() => Promise.resolve({ url: PAGE_URL, title: "" }));
    expect(await readPage(api, TAB)).toEqual({
      kind: "refused",
      refusal: "browser_page",
    });
  });

  it("marks the scan message as explicit when the read is explicit, and omits the field otherwise", async () => {
    const sent: unknown[] = [];
    const api = {
      tabs: {
        sendMessage: (_tabId: number, message: unknown) => {
          sent.push(message);
          return Promise.resolve({ url: PAGE_URL, title: "", blocks: [CLEAN_BLOCK] });
        },
      },
    } as unknown as Pick<ChromeLike, "tabs">;
    await readPage(api, TAB);
    await readPage(api, TAB, { explicit: true });
    expect(sent).toEqual([{ type: "scan" }, { type: "scan", explicit: true }]);
  });
});
