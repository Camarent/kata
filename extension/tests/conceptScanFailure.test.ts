import { describe, expect, it } from "vitest";
import { runConceptScan, type ConceptScanClient, type ConceptScanPage } from "../src/conceptScan";
import type { JobStatus, ScanClassification } from "../src/coreClient";

const PAGE: ConceptScanPage = {
  pageKey: "https://ex.test/lesson",
  blocks: [{ id: "b1", text: "The TCP handshake has three steps." }],
};
const OPTS = { pollMs: 0, maxWaitMs: 1000 };

const CACHED: ScanClassification = {
  areaId: 3,
  topicId: 7,
  area: "Networking",
  topic: "Transport",
  candidates: [],
};

/** A chunk's extract job that failed, storing `output` (or nothing when `output` is omitted). */
function failedJob(output?: Record<string, unknown>): JobStatus {
  return output === undefined
    ? { status: "failed", topic: null, known: null }
    : { status: "failed", topic: null, known: null, output };
}

/** A client with a cached classification, so the only job is the chunk's extract job (id 2). */
function clientWithFailedExtract(extract: JobStatus): ConceptScanClient {
  return {
    getClassification: async () => CACHED,
    scanClassify: async () => 1,
    scanExtract: async () => 2,
    jobStatus: async () => extract,
  };
}

describe("runConceptScan failed chunk carries the job's failure code and detail", () => {
  it("emits the code and the provider outcomes of a failed job", async () => {
    const client = clientWithFailedExtract(
      failedJob({
        error: "relay_offline",
        detail: [{ provider: "ollama", outcome: "timeout" }],
      }),
    );
    const out = await runConceptScan(client, PAGE, OPTS);
    expect("error" in out).toBe(false);
    expect(out).toMatchObject({
      chunks: [
        {
          chunkId: 0,
          state: "failed",
          reason: "job failed",
          code: "relay_offline",
          detail: [{ provider: "ollama", outcome: "timeout" }],
        },
      ],
    });
  });

  it("keeps the message of a parse_error detail entry", async () => {
    const client = clientWithFailedExtract(
      failedJob({
        error: "parse_error",
        detail: [{ provider: "ollama", outcome: "parse_error", message: "Expected a JSON object" }],
      }),
    );
    const out = await runConceptScan(client, PAGE, OPTS);
    expect("error" in out).toBe(false);
    expect(out).toMatchObject({
      chunks: [
        {
          chunkId: 0,
          state: "failed",
          code: "parse_error",
          detail: [{ provider: "ollama", outcome: "parse_error", message: "Expected a JSON object" }],
        },
      ],
    });
  });

  it("emits only the reason when the failed job stored no output", async () => {
    const client = clientWithFailedExtract(failedJob());
    const out = await runConceptScan(client, PAGE, OPTS);
    expect("error" in out).toBe(false);
    expect(out).toMatchObject({ chunks: [{ chunkId: 0, state: "failed", reason: "job failed" }] });
    const chunk = "error" in out ? undefined : out.chunks[0];
    expect(chunk).not.toHaveProperty("code");
    expect(chunk).not.toHaveProperty("detail");
  });

  it("drops detail entries whose provider or outcome is not a string", async () => {
    const client = clientWithFailedExtract(
      failedJob({
        error: "relay_offline",
        detail: [
          { provider: "ollama", outcome: "timeout" },
          { provider: 3, outcome: "timeout" },
          { provider: "strata" },
          "junk",
          { provider: "strata", outcome: "refused", extra: true },
        ],
      }),
    );
    const out = await runConceptScan(client, PAGE, OPTS);
    expect("error" in out).toBe(false);
    expect(out).toMatchObject({
      chunks: [
        {
          chunkId: 0,
          state: "failed",
          code: "relay_offline",
          detail: [
            { provider: "ollama", outcome: "timeout" },
            { provider: "strata", outcome: "refused" },
          ],
        },
      ],
    });
  });
});
