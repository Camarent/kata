import { describe, expect, it } from "vitest";
import {
  runConceptScan,
  type ConceptScanClient,
  type ConceptScanPage,
} from "../src/conceptScan";
import type {
  JobStatus,
  ScanClassification,
  ScanExtractInput,
} from "../src/coreClient";

const PAGE: ConceptScanPage = {
  pageKey: "https://ex.test/lesson",
  blocks: [
    { id: "b1", text: "The TCP handshake has three steps." },
    { id: "b2", text: "Call 555-0100." },
    { id: "b3", text: "Sliding windows control the flow." },
  ],
};
const OPTS = { pollMs: 0, maxWaitMs: 1000 };

/** The cached classification: no classify job runs, so every block is extracted. */
const CACHED: ScanClassification = {
  area_id: 3,
  topic_id: 7,
  area: "Networking",
  topic: "Transport",
  candidates: [],
};

/**
 * A fake core that answers each extract job with one concept per block. The concept id is derived from the
 * block's text, so the same page text always yields the same concept ids.
 */
function fakeScanClient() {
  const sent: ScanExtractInput[] = [];
  const outputs = new Map<number, Record<string, unknown>>();
  let nextJob = 1;
  const client: ConceptScanClient = {
    getClassification: () => Promise.resolve(CACHED),
    scanClassify: () =>
      Promise.reject(
        new Error("classify must not run with a cached classification"),
      ),
    scanExtract(input: ScanExtractInput) {
      sent.push(input);
      const id = nextJob;
      nextJob += 1;
      outputs.set(id, {
        areaId: 3,
        topicId: 7,
        blocks: input.blocks.map((block) => ({
          blockId: block.id,
          concepts: [
            {
              word: block.text.split(" ")[0] ?? "",
              conceptId: block.text.length,
              label: block.text,
              definition: "",
              state: "new",
              candidates: [],
            },
          ],
        })),
      });
      return Promise.resolve(id);
    },
    jobStatus(id: number) {
      const status: JobStatus = {
        status: "done",
        topic: null,
        known: null,
        output: outputs.get(id) ?? {},
      };
      return Promise.resolve(status);
    },
    cancelJob: () => Promise.resolve(),
  };
  return { client, sent };
}

describe("a rescan of identical page text", () => {
  it("sends the same chunk list on the second scan", async () => {
    const first = fakeScanClient();
    const second = fakeScanClient();
    await runConceptScan(first.client, PAGE, OPTS);
    await runConceptScan(second.client, PAGE, OPTS);
    expect(second.sent.map((input) => input.blocks)).toEqual(
      first.sent.map((input) => input.blocks),
    );
  });

  it("yields the same chunk count and the same concept ids", async () => {
    const first = await runConceptScan(fakeScanClient().client, PAGE, OPTS);
    const second = await runConceptScan(fakeScanClient().client, PAGE, OPTS);
    if ("error" in first || "error" in second) throw new Error("scan failed");
    expect(second.chunks.length).toBe(first.chunks.length);
    const ids = (result: typeof first) =>
      result.blocks.flatMap((block) =>
        block.concepts.map((item) => item.conceptId),
      );
    expect(ids(second)).toEqual(ids(first));
  });
});
