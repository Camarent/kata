import { describe, expect, it } from "vitest";
import type { Backend } from "../src/backgroundBackend";
import type { ConceptScanError, ConceptScanResult } from "../src/conceptScan";
import { handlePanelMessage } from "../src/backgroundPanel";

/** A backend whose concept scan waits until the test resolves it; records the signal each scan got. */
function scanBackend() {
  const scans: { signal?: AbortSignal; resolve: (result: ConceptScanResult | ConceptScanError) => void }[] = [];
  const backend = {
    scanConcepts(signal?: AbortSignal) {
      return new Promise<ConceptScanResult | ConceptScanError>((resolve) => scans.push({ signal, resolve }));
    },
  } as unknown as Backend;
  return { backend, scans };
}

describe("background panel handler", () => {
  it("replies with the not-available error for an image action, without calling the backend", async () => {
    const reply = await handlePanelMessage({} as Backend, { type: "panel:imageAction", label: "Explain" });
    expect(reply).toEqual({ ok: false, error: "image concepts are not available yet" });
  });

  it("a cancel aborts the running backend scan and replies scan cancelled", async () => {
    const { backend, scans } = scanBackend();
    const scan = handlePanelMessage(backend, { type: "panel:scanConcepts" });
    expect(await handlePanelMessage(backend, { type: "panel:scanCancel" })).toEqual({ ok: true });
    expect(await scan).toEqual({ ok: true, data: { error: "scan cancelled" } });
    expect(scans[0].signal?.aborted).toBe(true);
  });

  it("a cancel aborts every scan that overlaps it", async () => {
    const { backend, scans } = scanBackend();
    const first = handlePanelMessage(backend, { type: "panel:scanConcepts" });
    const second = handlePanelMessage(backend, { type: "panel:scanConcepts" });
    expect(await handlePanelMessage(backend, { type: "panel:scanCancel" })).toEqual({ ok: true });
    expect(await first).toEqual({ ok: true, data: { error: "scan cancelled" } });
    expect(await second).toEqual({ ok: true, data: { error: "scan cancelled" } });
    expect(scans[0].signal?.aborted).toBe(true);
    expect(scans[1].signal?.aborted).toBe(true);
  });

  it("an older scan that ends does not clear the cancel of the newer scan", async () => {
    const { backend, scans } = scanBackend();
    const first = handlePanelMessage(backend, { type: "panel:scanConcepts" });
    const second = handlePanelMessage(backend, { type: "panel:scanConcepts" });
    scans[0].resolve({ error: "page gave no blocks" });
    expect(await first).toEqual({ ok: true, data: { error: "page gave no blocks" } });
    await handlePanelMessage(backend, { type: "panel:scanCancel" });
    expect(await second).toEqual({ ok: true, data: { error: "scan cancelled" } });
    expect(scans[1].signal?.aborted).toBe(true);
    expect(scans[0].signal?.aborted).toBe(false);
  });
});
