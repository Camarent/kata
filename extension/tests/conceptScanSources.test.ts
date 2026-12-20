import { describe, expect, it, vi } from "vitest";
import { extractConceptChunk, type ChunkTarget, type ConceptScanClient } from "../src/conceptScan";
import type { JobStatus, ScanExtractInput } from "../src/coreClient";

const PAGE_KEY = "https://ex.test/lesson";
const TARGET: ChunkTarget = { areaId: 3, topicId: 7, area: "Networking", topic: "Transport" };
const OPTS = { pollMs: 0, maxWaitMs: 1000 };

/** One extract output: block 0 (the sent chunk) with one concept item. */
const EXTRACT_OUT = {
  blocks: [
    {
      blockId: 0,
      concepts: [
        {
          word: "handshake",
          conceptId: 40,
          label: "Three-way handshake",
          definition: "SYN, SYN-ACK, ACK",
          state: "new",
          candidates: [],
        },
      ],
    },
  ],
};

const done = (output: Record<string, unknown>): JobStatus => ({
  status: "done",
  topic: null,
  known: null,
  output,
});

/** A fake core whose one extract job answers with `EXTRACT_OUT`. */
function fakeClient() {
  const scanExtract = vi.fn(async (_input: ScanExtractInput) => 2);
  const jobStatus = vi.fn(async (_id: number) => done(EXTRACT_OUT));
  const client = { scanExtract, jobStatus };
  return { client: client as unknown as ConceptScanClient, scanExtract };
}

describe("extractConceptChunk concept sources", () => {
  it("fills each concept item's sources with the page url it was found on", async () => {
    const { client } = fakeClient();
    const out = await extractConceptChunk(client, TARGET, PAGE_KEY, 0, { id: "b1", text: "The TCP handshake." }, OPTS);
    expect(out.blocks[0]?.concepts[0]?.sources).toEqual([PAGE_KEY]);
  });
});
