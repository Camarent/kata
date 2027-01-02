import { describe, expect, it, vi } from "vitest";
import { type LastScanUse, saveLastScanUse, scanUsageOf, type ScanUsage } from "../src/scanUsage";
import { refreshScanUsage, scanHandlers } from "../src/sidepanelScan";
import type { PanelState } from "../src/sidepanelState";
import { renderScanTab } from "../src/sidepanelViews";
import { scanUsageText } from "../src/ui/scanStateStrings";
import type { StorageArea } from "../src/tokenStore";
import type { PanelHandlers } from "../src/types";
import { fakeDailyApi } from "./helpers/dailyApiFake";
import { fakePathHandlers } from "./helpers/pathHandlersFake";

/** An in-memory storage area: the usage record only needs get, set and remove. */
function memoryArea(): StorageArea {
  const items = new Map<string, unknown>();
  return {
    get: async (key) => (items.has(key) ? { [key]: items.get(key) } : {}),
    set: async (values) => {
      for (const [key, value] of Object.entries(values)) items.set(key, value);
    },
    remove: async (key) => {
      items.delete(key);
    },
  };
}

/** Handlers the Scan tab may call; this test only reads the rendered text, so no handler runs. */
function tabHandlers(): PanelHandlers {
  return {
    onTab: vi.fn(),
    dailyApi: fakeDailyApi(),
    onSignIn: vi.fn(),
    onDisconnect: vi.fn(),
    onChangeServer: vi.fn(),
    onCancelChange: vi.fn(),
    onKnown: vi.fn(async () => "saved" as const),
    onScan: vi.fn(async () => {}),
    onReview: vi.fn(async () => {}),
    onSetConcept: vi.fn(async () => {}),
    onCloseReview: vi.fn(),
    onOpenCourse: vi.fn(async () => {}),
    onOpenCoursePreview: vi.fn(async () => {}),
    onDeleteCourse: vi.fn(async () => {}),
    ...fakePathHandlers(),
    onCreateCourse: vi.fn(async () => {}),
    onRegenerateCourse: vi.fn(async () => {}),
    onModelhost: vi.fn(),
  };
}

const PAGE_URL = "https://example.test/page";
const ROW_PRICED = { model: "claude-haiku-5-5", calls: 2, input_tokens: 1_000_000, output_tokens: 0 };
const ROW_UNPRICED = { model: "unlisted-model", calls: 1, input_tokens: 5, output_tokens: 5 };

/** A page-info reply of the background, for the page the panel shows. */
function pageReply(pageKey: string) {
  return { ok: true as const, data: { pageKey, url: pageKey, title: "Page", text: "", secretBlocks: 0 } };
}

/** An API fake whose only call is the active page read. */
function apiShowing(pageKey: string) {
  return { runtime: { sendMessage: vi.fn(async () => pageReply(pageKey)) } };
}

function recordOf(pageKey: string, kind: "scan" | "changes"): LastScanUse {
  return { pageKey, kind, rows: [ROW_PRICED] };
}

describe("scan usage line on the scan tab", () => {
  it("shows the line of the last scan once it has ended", () => {
    const state: PanelState = {
      session: null,
      status: { kind: "idle" },
      scanUsage: { kind: "scan", calls: 3, tokens: 39, usd: null, unpricedTokens: 0 },
    };
    const tab = renderScanTab(state, tabHandlers());
    expect(tab.querySelector(".scan-usage")?.textContent).toBe("This scan: 3 calls, 39 tokens");
  });

  it("shows no usage line before a scan has ended", () => {
    const tab = renderScanTab({ session: null, status: { kind: "idle" } }, tabHandlers());
    expect(tab.querySelector(".scan-usage")).toBeNull();
  });
});

describe("scan usage text", () => {
  it("shows money only for priced models", () => {
    const priced: ScanUsage = { kind: "scan", calls: 12, tokens: 34_000, usd: 0.08, unpricedTokens: 0 };
    const unpriced: ScanUsage = { kind: "scan", calls: 12, tokens: 34_000, usd: null, unpricedTokens: 34_000 };
    const mixed: ScanUsage = { kind: "scan", calls: 12, tokens: 34_000, usd: 0.08, unpricedTokens: 5_000 };
    expect(scanUsageText(priced)).toBe("This scan: 12 calls, 34k tokens, $0.08");
    expect(scanUsageText(unpriced)).toBe("This scan: 12 calls, 34k tokens");
    expect(scanUsageText(mixed)).toBe("This scan: 12 calls, 34k tokens, $0.08 + 5k tokens unpriced");
  });

  it("names a rescan as changed parts", () => {
    const rescan: ScanUsage = { kind: "changes", calls: 2, tokens: 900, usd: 0.1, unpricedTokens: 0 };
    expect(scanUsageText(rescan)).toBe("Changed parts: 2 calls, 900 tokens, $0.10");
  });

  it("prices the record with the shipped price and sums the calls and tokens", () => {
    const usage = scanUsageOf({ pageKey: PAGE_URL, kind: "scan", rows: [ROW_PRICED, ROW_UNPRICED] }, {});
    expect(usage).toEqual({ kind: "scan", calls: 3, tokens: 1_000_010, usd: 0.1, unpricedTokens: 10 });
  });
});

describe("scan usage line follows the stored record", () => {
  it("a rescan updates the line without a panel scan", async () => {
    const area = memoryArea();
    const state = { session: null, status: { kind: "idle" } } as PanelState;
    await saveLastScanUse(area, { pageKey: PAGE_URL, kind: "scan", rows: [ROW_PRICED] });
    await refreshScanUsage(apiShowing(PAGE_URL), area, state, vi.fn());
    expect(state.scanUsage?.kind).toBe("scan");
    await saveLastScanUse(area, { pageKey: PAGE_URL, kind: "changes", rows: [ROW_UNPRICED] });
    await refreshScanUsage(apiShowing(PAGE_URL), area, state, vi.fn());
    expect(scanUsageText(state.scanUsage as ScanUsage)).toBe("Changed parts: 1 calls, 10 tokens");
  });

  it("the record of another page is not shown", async () => {
    const area = memoryArea();
    const state = { session: null, status: { kind: "idle" } } as PanelState;
    await saveLastScanUse(area, { pageKey: "https://other.test/", kind: "scan", rows: [ROW_PRICED] });
    await refreshScanUsage(apiShowing(PAGE_URL), area, state, vi.fn());
    expect(state.scanUsage).toBeUndefined();
  });

  it("no line while a scan runs", async () => {
    const area = memoryArea();
    const state = { session: null, status: { kind: "scanning" } } as PanelState;
    await saveLastScanUse(area, recordOf(PAGE_URL, "scan"));
    await refreshScanUsage(apiShowing(PAGE_URL), area, state, vi.fn());
    expect(state.scanUsage).toBeUndefined();
  });
});

/** A scan result with no chunks: the scan's concepts are not the point of these tests. */
const EMPTY_SCAN_RESULT = {
  ok: true as const,
  data: {
    areaId: 1,
    topicId: 1,
    area: "Area",
    topic: "Topic",
    blocks: [],
    chunks: [],
  },
};

/** A promise the test resolves by hand, to hold one step of a scan open. */
function gate(): { opened: Promise<void>; open: () => void } {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

describe("scan usage line around a scan", () => {
  it("shows the stored record of the page once the scan has ended", async () => {
    const area = memoryArea();
    await saveLastScanUse(area, recordOf(PAGE_URL, "scan"));
    const state = { session: null, status: { kind: "idle" } } as PanelState;
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: vi.fn(async (message: unknown) =>
            (message as { type: string }).type === "panel:scanPage" ? pageReply(PAGE_URL) : EMPTY_SCAN_RESULT,
          ),
        },
      },
      area,
      state,
      draw: () => {},
    });
    await scan.onScan();
    expect(state.status.kind).toBe("idle");
    expect(state.scanUsage).toEqual(scanUsageOf(recordOf(PAGE_URL, "scan"), {}));
    const tab = renderScanTab(state, tabHandlers());
    expect(tab.querySelector(".scan-usage")?.textContent).toBe(scanUsageText(state.scanUsage as ScanUsage));
  });

  it("clears the usage line of the last scan as soon as a new scan starts", async () => {
    const area = memoryArea();
    await saveLastScanUse(area, recordOf(PAGE_URL, "scan"));
    const state = { session: null, status: { kind: "idle" } } as PanelState;
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: vi.fn(async (message: unknown) =>
            (message as { type: string }).type === "panel:scanPage" ? pageReply(PAGE_URL) : EMPTY_SCAN_RESULT,
          ),
        },
      },
      area,
      state,
      draw: () => {},
    });
    await scan.onScan();
    expect(state.scanUsage).toBeDefined();
    const second = scan.onScan();
    expect(state.scanUsage).toBeUndefined();
    await second;
    expect(state.scanUsage).toBeDefined();
  });

  it("shows no line when the ended scan reads its record while a newer scan runs", async () => {
    const area = memoryArea();
    await saveLastScanUse(area, recordOf(PAGE_URL, "scan"));
    const state = { session: null, status: { kind: "idle" } } as PanelState;
    const pageRead = gate();
    const newerReply = gate();
    let pageReads = 0;
    let scans = 0;
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: vi.fn(async (message: unknown) => {
            if ((message as { type: string }).type === "panel:scanPage") {
              pageReads += 1;
              await pageRead.opened;
              return pageReply(PAGE_URL);
            }
            scans += 1;
            if (scans > 1) await newerReply.opened;
            return EMPTY_SCAN_RESULT;
          }),
        },
      },
      area,
      state,
      draw: () => {},
    });
    const first = scan.onScan();
    await vi.waitFor(() => expect(pageReads).toBe(1));
    // Act: a newer scan starts while the first scan's record read is held open.
    const second = scan.onScan();
    pageRead.open();
    await first;
    // Assert: the first scan ended during the newer scan, so it sets no line.
    expect(state.scanUsage).toBeUndefined();
    newerReply.open();
    await second;
    expect(state.scanUsage).toEqual(scanUsageOf(recordOf(PAGE_URL, "scan"), {}));
  });
});
