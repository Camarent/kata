import { describe, expect, it, vi } from "vitest";
import type { ScanGraphInput } from "../src/coreClientGraph";
import type { PageRefusal, PanelReply } from "../src/messages";
import { failureMessage, hasFailureCopy, leftOutText, refusalText } from "../src/ui/failureMessages";
import { renderScanStrip, type ScanStripChunk } from "../src/ui/panel/scanStrip";
import type { PanelState, ScanLeftOut } from "../src/sidepanelState";
import { NOT_PICKED_SKIP_REASON, UNSEEN_SKIP_REASON, type ConceptScanResult } from "../src/conceptScan";
import { leftOutOf, scanHandlers } from "../src/sidepanelScan";

const REFUSALS: PageRefusal[] = ["browser_page", "pdf", "error_page", "near_empty"];

const NO_LEFT_OUT: ScanLeftOut = { secretBlocks: 0, badLines: 0, unseen: 0, notPicked: 0 };

/** The strip for a finished scan with no failed row: only the props under test differ. */
function strip(overrides: Partial<Parameters<typeof renderScanStrip>[0]> = {}): HTMLElement {
  const chunks: ScanStripChunk[] = [{ chunkId: 0, state: "done", position: 1, total: 1 }];
  return renderScanStrip({ running: false, chunks, onStop: vi.fn(), onRetryChunk: vi.fn(), ...overrides });
}

/** One failed graph part of a three-part page, the same shape the graph read keeps. */
function graphPart(partIndex: number): ScanGraphInput {
  return { pageKey: "https://example.test/a", url: "https://example.test/a", title: "A", text: "t", partIndex, partTotal: 3 };
}

describe("refusal text", () => {
  it("gives each refusal its own text", () => {
    const texts = REFUSALS.map((refusal) => refusalText(refusal));
    expect(new Set(texts).size).toBe(REFUSALS.length);
  });

  it("browser_page says browser pages, PDFs and files cannot be scanned and to open a web page or reload", () => {
    const text = refusalText("browser_page");
    expect(text).toContain("Browser pages, PDFs and files cannot be scanned");
    expect(text).toContain("open a web page or reload this one");
  });

  it("pdf, error_page and near_empty name their reason", () => {
    expect(refusalText("pdf")).toContain("PDF");
    expect(refusalText("error_page")).toContain("returned an error");
    expect(refusalText("near_empty")).toContain("too little text");
  });

  it("a refusal code as the failure code shows the refusal text, not the unknown copy", () => {
    expect(failureMessage("pdf").message).toBe(refusalText("pdf"));
  });

  it("counts every refusal code as failure copy, so the panel shows its text and no generic error", () => {
    expect(REFUSALS.filter((refusal) => !hasFailureCopy(refusal))).toEqual([]);
  });
});

describe("left-out lines", () => {
  it("names the secret-filtered parts with their count", () => {
    expect(leftOutText("secretBlocks", 2)).toBe("Left out, may hold a password or key: 2");
  });

  it("names the unreadable answer lines with their count", () => {
    expect(leftOutText("badLines", 3)).toBe("Answer lines that could not be read: 3");
  });

  it("gives unseen parts a text different from unpicked parts", () => {
    expect(leftOutText("unseen", 1)).not.toBe(leftOutText("notPicked", 1));
  });
});

describe("scan result left-out counts", () => {
  const SKIPPED_RESULT: ConceptScanResult = {
    areaId: 1,
    topicId: 1,
    area: "area",
    topic: "topic",
    blocks: [],
    chunks: [
      { chunkId: 0, state: "skipped", reason: UNSEEN_SKIP_REASON },
      { chunkId: 1, state: "skipped", reason: NOT_PICKED_SKIP_REASON },
      { chunkId: 2, state: "skipped", reason: NOT_PICKED_SKIP_REASON },
      { chunkId: 3, state: "done" },
    ],
    badLines: 4,
  };

  it("counts unseen and unpicked skipped parts apart, with secret blocks and bad lines", () => {
    expect(leftOutOf({ ...SKIPPED_RESULT, secretBlocks: 2 })).toEqual({ secretBlocks: 2, badLines: 4, unseen: 1, notPicked: 2 });
  });

  it("counts zero secret blocks when the result carries none", () => {
    expect(leftOutOf(SKIPPED_RESULT).secretBlocks).toBe(0);
  });
});

describe("scan strip left-out lines", () => {
  it("shows the secret line with the count when secretBlocks is above 0", () => {
    const wrap = strip({ leftOut: { ...NO_LEFT_OUT, secretBlocks: 2 } });
    expect(wrap.textContent).toContain("Left out, may hold a password or key: 2");
  });

  it("shows the bad-lines line with the count when badLines is above 0", () => {
    const wrap = strip({ leftOut: { ...NO_LEFT_OUT, badLines: 4 } });
    expect(wrap.textContent).toContain("Answer lines that could not be read: 4");
  });

  it("shows unseen and unpicked parts on separate lines", () => {
    const wrap = strip({ leftOut: { ...NO_LEFT_OUT, unseen: 1, notPicked: 5 } });
    const lines = wrap.querySelectorAll(".scan-left-out");
    expect(lines).toHaveLength(2);
  });

  it("draws no left-out line when every count is zero or the scan left nothing out", () => {
    expect(strip({ leftOut: NO_LEFT_OUT }).querySelectorAll(".scan-left-out")).toHaveLength(0);
    expect(strip().querySelectorAll(".scan-left-out")).toHaveLength(0);
  });
});

describe("failed graph part rows", () => {
  it("shows a row with Retry for each failed part, and Retry calls the handler with that part's index only", () => {
    const onGraphPartRetry = vi.fn();
    const wrap = strip({ graphPartFailures: [graphPart(0), graphPart(2)], onGraphPartRetry });
    const rows = wrap.querySelectorAll("li.scan-failed-chunk");
    expect(rows).toHaveLength(2);
    expect(rows[1]?.textContent).toContain("Page graph part 3 of 3");
    rows[1]?.querySelector("button")?.click();
    expect(onGraphPartRetry).toHaveBeenCalledTimes(1);
    expect(onGraphPartRetry).toHaveBeenCalledWith(2);
  });

  it("draws no graph part row without a Retry handler", () => {
    const wrap = strip({ graphPartFailures: [graphPart(0)] });
    expect(wrap.querySelectorAll("li.scan-failed-chunk")).toHaveLength(0);
  });
});

describe("new scan start clears the earlier left-out lines", () => {
  it("clears scanLeftOut when a new scan starts, so no stale left-out line is drawn", async () => {
    // Arrange: an earlier scan left two blocks out; the reply of the new scan is still in flight.
    const state: PanelState = {
      session: null,
      status: { kind: "idle" },
      scanLeftOut: { ...NO_LEFT_OUT, secretBlocks: 2 },
    };
    let release: (value: PanelReply | PromiseLike<PanelReply>) => void = () => {};
    const scan = scanHandlers({
      api: { runtime: { sendMessage: () => new Promise((resolve) => (release = resolve)) } },
      state,
      draw: () => {},
    });
    // Act: start the scan; the start block runs before the reply arrives.
    const started = scan.onScan();
    // Assert: the earlier left-out lines are gone while the new scan runs.
    expect(state.status.kind).toBe("scanning");
    expect(state.scanLeftOut).toBeUndefined();
    // Cleanup: settle the reply so the scan ends.
    release({ ok: false, error: "stopped" });
    await started;
  });
});
