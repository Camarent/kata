import { describe, expect, it } from "vitest";
import type { ComponentChild } from "preact";
import { createScanRun, type ScanRunDeps } from "../src/cardScanRun";
import type { ConceptScanResult } from "../src/conceptScan";

/** A scan reply with one new concept of the given id, or with no concept at all when id is null. */
function scanReply(conceptId: number | null | undefined): unknown {
  const concepts =
    conceptId === undefined ? [] : [{ conceptId, state: "new", label: "A" }];
  return {
    ok: true,
    data: {
      blocks: [{ blockId: "1", skipped: false, concepts }],
    } as unknown as ConceptScanResult,
  };
}

/** Deps whose runtime answers each panel:scanConcepts with the next reply in order. */
function depsWith(replies: unknown[]): ScanRunDeps {
  const queue = [...replies];
  const runtime = {
    sendMessage: (message: { type: string }): Promise<unknown> => {
      if (message.type === "panel:scanCancel")
        return Promise.resolve(undefined);
      // The study match of the page: one match for any names; the scan tests read the match, not its lookup.
      if (message.type === "panel:studyConcept")
        return Promise.resolve({
          ok: true,
          data: { status: "match", conceptId: 7 },
        });
      return Promise.resolve(queue.shift());
    },
  };
  return {
    runtime,
    doc: document,
    getFocusEnds: () => null,
    isScanShown: () => true,
    isCurrent: (_card: ComponentChild) => true,
    reportPage: () => undefined,
    draw: () => undefined,
    showMain: () => undefined,
    setJoke: () => undefined,
    paint: () => undefined,
    onOpenPanel: () => undefined,
    jokeAllowed: () => false,
  } as unknown as ScanRunDeps;
}

describe("scan run concept", () => {
  it("a done scan sets the study match of the page", async () => {
    const run = createScanRun(depsWith([scanReply(7)]));
    await run.scan();
    expect(run.studyMatch()).toEqual({ status: "match", conceptId: 7 });
  });

  it("an empty scan after a done scan clears the study match", async () => {
    const run = createScanRun(depsWith([scanReply(7), scanReply(undefined)]));
    await run.scan();
    await run.scan();
    expect(run.studyMatch()).toBeNull();
  });

  it("cancelling a scan clears the study match", async () => {
    const run = createScanRun(depsWith([scanReply(7)]));
    await run.scan();
    run.cancelScan();
    expect(run.studyMatch()).toBeNull();
  });
});
