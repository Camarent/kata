import { describe, expect, it } from "vitest";
import { runConceptScan, type ConceptScanClient, type ConceptScanPage } from "../src/conceptScan";
import type { JobStatus, ScanClassification } from "../src/coreClient";
import { CoreClient } from "../src/coreClient";
import { fakeCoreFetch } from "./helpers/coreMocks";

const PAGE: ConceptScanPage = {
  pageKey: "https://ex.test/lesson",
  blocks: [{ id: "b1", text: "The TCP handshake has three steps." }],
};
const TWO_BLOCK_PAGE: ConceptScanPage = {
  pageKey: "https://ex.test/lesson",
  blocks: [
    { id: "b1", text: "The TCP handshake has three steps." },
    { id: "b2", text: "Call 555-0100." },
  ],
};
const OPTS = { pollMs: 0, maxWaitMs: 1000 };

const CACHED: ScanClassification = {
  area_id: 3,
  topic_id: 7,
  area: "Networking",
  topic: "Transport",
  candidates: [],
};

const QUEUED: JobStatus = { status: "queued", topic: null, known: null };

/** A client whose jobs stay queued and whose Stop comes on the first status poll; cancels are recorded by job id. */
function stoppedClient(controller: AbortController, cancelled: number[], cached: ScanClassification | null): ConceptScanClient {
  return {
    getClassification: async () => cached,
    scanClassify: async () => 1,
    scanExtract: async () => 2,
    jobStatus: async () => {
      controller.abort();
      return QUEUED;
    },
    cancelJob: async (id: number) => {
      cancelled.push(id);
    },
  };
}

describe("CoreClient.cancelJob", () => {
  it("posts POST /jobs/{job_id}/cancel for the job", async () => {
    const fetchImpl = fakeCoreFetch({
      "POST /jobs/{job_id}/cancel": () =>
        new Response(JSON.stringify({ id: 7, status: "cancelled" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    const client = new CoreClient({
      baseUrl: "http://127.0.0.1:8080",
      auth: { accessToken: async () => "t", refresh: async () => null },
      timeoutMs: 1000,
      fetchImpl,
    });
    await client.cancelJob(7);
    expect(fetchImpl.calls[0]?.method).toBe("POST");
    expect(fetchImpl.calls[0]?.url.pathname.endsWith("/jobs/7/cancel")).toBe(true);
  });
});

describe("runConceptScan Stop cancels the jobs it queued", () => {
  it("cancels the open extract job once when Stop comes during its poll", async () => {
    const controller = new AbortController();
    const cancelled: number[] = [];
    const out = await runConceptScan(stoppedClient(controller, cancelled, CACHED), PAGE, { ...OPTS, signal: controller.signal });
    expect(cancelled).toEqual([2]);
    expect(out).toMatchObject({ error: "scan cancelled", cancelled: true });
  });

  it("cancels the classify job when Stop comes during classification", async () => {
    const controller = new AbortController();
    const cancelled: number[] = [];
    await runConceptScan(stoppedClient(controller, cancelled, null), PAGE, { ...OPTS, signal: controller.signal });
    expect(cancelled).toEqual([1]);
  });

  it("cancels a job whose queue request was still open when Stop came, and queues no new job", async () => {
    const controller = new AbortController();
    const cancelled: number[] = [];
    let queued = 0;
    const client: ConceptScanClient = {
      getClassification: async () => CACHED,
      scanClassify: async () => 1,
      scanExtract: async () => {
        queued += 1;
        controller.abort();
        return 5;
      },
      jobStatus: async () => QUEUED,
      cancelJob: async (id: number) => {
        cancelled.push(id);
      },
    };
    const out = await runConceptScan(client, PAGE, { ...OPTS, signal: controller.signal });
    expect(cancelled).toEqual([5]);
    expect(queued).toBe(1);
    expect(out).toMatchObject({ cancelled: true });
  });

  it("cancels a job whose status poll threw before the Stop", async () => {
    const controller = new AbortController();
    const cancelled: number[] = [];
    let jobs = 0;
    const client: ConceptScanClient = {
      getClassification: async () => CACHED,
      scanClassify: async () => 1,
      scanExtract: async () => (jobs += 1) + 1,
      jobStatus: async (id: number) => {
        // The first extract job's poll throws; the Stop comes only once its chunk reported failed.
        if (id === 2) throw new Error("poll exploded");
        return QUEUED;
      },
      cancelJob: async (id: number) => {
        cancelled.push(id);
      },
    };
    const out = await runConceptScan(client, TWO_BLOCK_PAGE, {
      ...OPTS,
      signal: controller.signal,
      onChunk: (event) => {
        if (event.chunkId === 0 && event.state === "failed") controller.abort();
      },
    });
    // Both the job whose poll threw before the Stop and the open one at the Stop got one cancelJob.
    expect([...cancelled].sort((a, b) => a - b)).toEqual([2, 3]);
    expect(out).toMatchObject({ error: "scan cancelled", cancelled: true });
  });

  it("a failing cancelJob changes nothing else in the scan's error", async () => {
    const controller = new AbortController();
    const client = stoppedClient(controller, [], CACHED);
    client.cancelJob = async () => {
      throw new Error("core unreachable");
    };
    const out = await runConceptScan(client, PAGE, { ...OPTS, signal: controller.signal });
    expect(out).toEqual({ error: "scan cancelled", cancelled: true });
  });

  it("a failed scan never has the cancelled flag", async () => {
    const client: ConceptScanClient = {
      getClassification: async () => CACHED,
      scanClassify: async () => 1,
      scanExtract: async () => 2,
      jobStatus: async () => ({ status: "failed", topic: null, known: null }),
      cancelJob: async () => undefined,
    };
    const out = await runConceptScan(client, PAGE, OPTS);
    expect(out).not.toHaveProperty("cancelled");
  });
});
