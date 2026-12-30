// Bench driver: runs the extension's concept scanner (createConceptScanner) and relay loop
// (startRelayLoop) against a live core. One JSON command per line on stdin, NDJSON events on
// stdout. The API key never enters argv: it is read from KATA_BENCH_API_KEY and only stored in the
// in-memory storage the engine reads.
import * as readline from "node:readline";
import { JSDOM } from "jsdom";
import { scanBlocks } from "../../extension/src/scanner";
import { createConceptScanner, pageKeyOf } from "../../extension/src/backgroundRescan";
import { startRelayLoop, type RelayLoop } from "../../extension/src/relayLoop";
import { relayApi, type RelayApi, type RelayCall } from "../../extension/src/coreClientRelay";
import { CoreClient } from "../../extension/src/coreClient";
import { readPage } from "../../extension/src/pageRead";
import { TokenStore, type StorageArea } from "../../extension/src/tokenStore";
import { createScannedPageStore } from "../../extension/src/scannedPages";
import type { ChromeLike } from "../../extension/src/messages";
import type { ConceptScanResult, ScanChunkEvent } from "../../extension/src/conceptScan";
import type { NeutralResult } from "../../extension/src/neutral";

interface DriverConfig {
  baseUrl: string;
  token: string;
  providerUrl: string;
  quickModel: string;
  strongModel: string;
  pollMs: number;
  maxWaitMs: number;
}

interface PageInput {
  page: string;
  url: string;
  title: string;
  text: string;
}

const TAB_ID = 1;
const FAR_FUTURE_MS = 4102444800000; // 2100-01-01, later than any clock here

function parseConfig(raw: string | undefined): DriverConfig {
  if (raw === undefined) throw new Error("missing JSON config in argv[2]");
  const value = JSON.parse(raw) as Partial<DriverConfig>;
  for (const key of ["baseUrl", "token", "providerUrl", "quickModel", "strongModel"] as const) {
    if (typeof value[key] !== "string") throw new Error(`config.${key} must be a string`);
  }
  if (typeof value.pollMs !== "number" || typeof value.maxWaitMs !== "number") {
    throw new Error("config.pollMs and config.maxWaitMs must be numbers");
  }
  return value as DriverConfig;
}

/** In-memory stand-in for chrome.storage.local, same shape as the extension's StorageArea. */
function memoryArea(): StorageArea {
  const data: Record<string, unknown> = {};
  return {
    async get(key) {
      return key in data ? { [key]: data[key] } : {};
    },
    async set(items) {
      Object.assign(data, items);
    },
    async remove(key) {
      delete data[key];
    },
  };
}

/** The fixture page as a document: an outline bullet is a paragraph, every other line a heading. */
function pageDocument(text: string): Document {
  const dom = new JSDOM("<!doctype html><body></body>");
  // The scanner reads the browser global `Node` (Node.TEXT_NODE); expose jsdom's as in a page.
  Object.assign(globalThis, { Node: dom.window.Node });
  const doc = dom.window.document;
  for (const line of text.split("\n").map((raw) => raw.trim()).filter((raw) => raw !== "")) {
    const bullet = line.startsWith("- ");
    const el = doc.createElement(bullet ? "p" : "h2");
    el.textContent = bullet ? line.slice(2) : line;
    doc.body.append(el);
  }
  return doc as unknown as Document;
}

const now = (): number => Date.now();
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type Auth = { accessToken: () => Promise<string>; refresh: () => Promise<null> };
type Scanner = ReturnType<typeof createConceptScanner>;

/** What the commands and the scanner share: the config, the page under test, the scanner and the relay. */
interface Bench {
  config: DriverConfig;
  session: { baseUrl: string };
  api: ChromeLike;
  page: { current?: PageInput };
  scanner: Scanner;
  relayLoop: RelayLoop;
  lastResult: Map<string, ConceptScanResult>;
}

function emit(event: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

/** Save the session, the OIDC tokens and the cloud setup that the relay and the scanner read. */
async function seedStorage(config: DriverConfig, apiKey: string, area: StorageArea, tokens: TokenStore): Promise<void> {
  await tokens.saveSession({ baseUrl: config.baseUrl });
  await tokens.saveOidcTokens({
    accessToken: config.token,
    refreshToken: "bench-refresh-token",
    expiresAt: FAR_FUTURE_MS,
  });
  const setup = { id: "bench-setup", name: "Bench", kind: "anthropic", baseUrl: config.providerUrl, apiKey };
  const entry = (model: string) => ({ setupId: setup.id, model, limitField: "max_tokens", readsImages: null });
  await area.set({
    cloudSetups: { setups: [setup], levels: { quick: [entry(config.quickModel)], strong: [entry(config.strongModel)] } },
  });
  await area.set({ engineOrder: "cloud" });
}

/** Start the relay loop; each relay result posted is logged to stdout with the usage it reports. */
function startRelay(config: DriverConfig, area: StorageArea, session: { baseUrl: string }, auth: Auth): RelayLoop {
  // Answer log: one entry per relay result posted, with the usage it reports.
  const answers: { t: number; input: number; output: number }[] = [];
  const relayFor = (baseUrl: string): RelayApi => {
    const inner = relayApi(new CoreClient({ baseUrl, auth, timeoutMs: config.maxWaitMs }));
    return {
      takeNext: (targets) => inner.takeNext(targets),
      postResult: async (call: RelayCall, result: NeutralResult, attempts) => {
        answers.push({
          t: now(),
          input: result.usage?.input_tokens ?? 0,
          output: result.usage?.output_tokens ?? 0,
        });
        emit({ type: "answer", t: answers[answers.length - 1].t, input: answers[answers.length - 1].input, output: answers[answers.length - 1].output });
        await inner.postResult(call, result, attempts);
      },
      postFailure: (call, reason, guard, attempts) => inner.postFailure(call, reason, guard, attempts),
    };
  };

  return startRelayLoop(
    {
      signedInSession: async () => session,
      relayFor,
      engine: {
        fetch: (input, init) => fetch(input, init),
        storage: area,
        permissions: { contains: async () => true },
        clock: { now: () => now() },
        cache: { model: {} },
      },
    },
    config.pollMs,
    (err) => {
      emit({ type: "relay_error", error: err instanceof Error ? err.message : String(err) });
    },
    async () => 1,
  );
}

/** The chrome.tabs stub the scanner reads the page through: the current page is one block. */
function pageApi(page: { current?: PageInput }): ChromeLike {
  return {
    tabs: {
      sendMessage: async (_tabId: number, message: { type?: string }) => {
        if (message?.type === "scan") {
          if (page.current === undefined) throw new Error("no current page");
          const blocks = scanBlocks(pageDocument(page.current.text)).map(({ id, text }) => ({ id, text }));
          return { url: page.current.url, title: page.current.title, blocks };
        }
        return null;
      },
      query: async () => [{ id: TAB_ID, url: page.current?.url }],
    },
  } as unknown as ChromeLike;
}

/** Build the bench: seeded storage, the relay loop, the page stub and the concept scanner. */
async function startBench(config: DriverConfig, apiKey: string): Promise<Bench> {
  const area = memoryArea();
  const tokens = new TokenStore(area);
  await seedStorage(config, apiKey, area, tokens);
  const session = { baseUrl: config.baseUrl };
  const auth: Auth = { accessToken: async () => config.token, refresh: async () => null };
  const clientFor = (s: { baseUrl: string }): CoreClient =>
    new CoreClient({ baseUrl: s.baseUrl, auth, timeoutMs: config.maxWaitMs });
  const relayLoop = startRelay(config, area, session, auth);
  const page: { current?: PageInput } = {};
  const api = pageApi(page);
  const scanner = createConceptScanner({
    api,
    tokens,
    clientFor,
    pollMs: config.pollMs,
    maxWaitMs: config.maxWaitMs,
    pages: createScannedPageStore(area),
  });
  return { config, session, api, page, scanner, relayLoop, lastResult: new Map() };
}

const partsOf = (result: ConceptScanResult): number =>
  result.chunks.filter((chunk) => chunk.state !== "skipped").length;

const failureOf = (result: ConceptScanResult): string | undefined => {
  const failed = result.chunks.find((chunk) => chunk.state === "failed");
  return failed === undefined ? undefined : `a part failed: ${failed.reason ?? "no reason"}`;
};

/** The initial pass: scan the page and report its first done part and the part count. */
async function scanPage(bench: Bench, input: PageInput): Promise<void> {
  const { scanner, lastResult, page } = bench;
  page.current = input;
  const start = now();
  let firstDone: number | null = null;
  let parts = 0;
  const read = await readPage(bench.api, TAB_ID, { explicit: true });
  if (read.kind === "refused") {
    emit({ type: "phase_error", page: input.page, pass: "initial", error: `page refused: ${read.refusal}` });
    return;
  }
  const onChunk = (event: ScanChunkEvent): void => {
    if (event.state === "done" && firstDone === null) firstDone = now();
    parts = event.total;
  };
  const result = await scanner.scanBlocks(bench.session, TAB_ID, pageKeyOf(read.page.url), read.page, undefined, onChunk);
  const done = now();
  const failure = "error" in result ? result.error : failureOf(result);
  if (failure !== undefined || "error" in result) {
    emit({ type: "phase_error", page: input.page, pass: "initial", start, done, error: failure });
    return;
  }
  lastResult.set(input.page, result);
  emit({
    type: "phase",
    page: input.page,
    pass: "initial",
    start,
    firstDone,
    done,
    parts: parts > 0 ? parts : partsOf(result),
  });
}

/** Poll the scanner until its current result differs from `first` and every part is settled, or the deadline passes. */
async function waitForChange(scanner: Scanner, first: ConceptScanResult, deadline: number): Promise<ConceptScanResult | undefined> {
  while (now() < deadline) {
    const current = scanner.current();
    if (current !== undefined && current.result !== first) {
      const states = current.result.chunks.map((chunk) => chunk.state);
      if (states.every((state) => state === "done" || state === "failed" || state === "skipped")) {
        return current.result;
      }
    }
    await sleep(100);
  }
  return undefined;
}

/** The changed pass: mark the page mutated, wait for the rescan and report it. */
async function mutatePage(bench: Bench, input: PageInput): Promise<void> {
  const { scanner, lastResult, page, config } = bench;
  page.current = input;
  const first = lastResult.get(input.page);
  if (first === undefined) {
    emit({ type: "phase_error", page: input.page, pass: "changed", error: "no initial scan result" });
    return;
  }
  const start = now();
  scanner.startRescan(TAB_ID, pageKeyOf(input.url), first, true);
  scanner.pageMutated(TAB_ID);
  const changed = await waitForChange(scanner, first, start + config.maxWaitMs);
  const done = now();
  if (changed === undefined) {
    emit({ type: "phase_error", page: input.page, pass: "changed", start, done, error: "rescan did not finish in time" });
    return;
  }
  const failure = failureOf(changed);
  if (failure !== undefined) {
    emit({ type: "phase_error", page: input.page, pass: "changed", start, done, error: failure });
    return;
  }
  lastResult.set(input.page, changed);
  emit({
    type: "phase",
    page: input.page,
    pass: "changed",
    start,
    // The rescan reports no per-part progress: its first done part is the merged result itself.
    firstDone: done,
    done,
    parts: partsOf(changed),
  });
}

async function handle(bench: Bench, cmd: { cmd: string } & Record<string, unknown>): Promise<void> {
  if (cmd.cmd === "scan") {
    await scanPage(bench, cmd as unknown as { cmd: string } & PageInput);
    return;
  }
  if (cmd.cmd === "mutate") {
    await mutatePage(bench, cmd as unknown as { cmd: string } & PageInput);
    return;
  }
  if (cmd.cmd === "flush") {
    // Every answer event written before this line belongs to the pass that just went quiet.
    emit({ type: "flushed" });
    return;
  }
  if (cmd.cmd === "stop") {
    bench.relayLoop.stop();
    bench.scanner.stopRescan();
    emit({ type: "stopped" });
    process.exit(0);
  }
  throw new Error(`unknown command: ${String(cmd.cmd)}`);
}

async function main(): Promise<void> {
  const config = parseConfig(process.argv[2]);
  // The key comes only from the environment; it is never logged and never printed.
  const apiKey = process.env.KATA_BENCH_API_KEY ?? "";
  const bench = await startBench(config, apiKey);

  const rl = readline.createInterface({ input: process.stdin });
  let chain: Promise<void> = Promise.resolve();
  // A closed stdin means the bench is done or failed: the relay lanes must not keep the process alive.
  rl.on("close", () => process.exit(0));
  rl.on("line", (line) => {
    const run = async (): Promise<void> => {
      await handle(bench, JSON.parse(line) as { cmd: string });
    };
    chain = chain.then(run, run);
  });
  emit({ type: "ready" });
  // Keep the process alive on the open stdin and the relay lanes; commands arrive per line.
  await new Promise<void>(() => undefined);
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
