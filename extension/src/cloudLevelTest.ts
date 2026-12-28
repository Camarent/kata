/**
 * Tests every entry of both cloud level lists with a short task in kata's reply format. Each entry is called
 * through its own setup's adapter with the injected fetch, one entry after another. The results name the entry's
 * setup, model and outcome; the learned traits (limitField, readsImages) are written back per entry.
 */

import { adaptersByKind, type AdapterOutcome, type LimitField } from "./cloudAdapters";
import { cloudOriginPattern, relayReasonOf, type CloudLevelDeps } from "./cloudLevel";
import {
  CLOUD_LEVELS,
  saveEntryTraits,
  type CloudLevel,
  type CloudSetup,
  type CloudSetups,
  type LevelEntry,
} from "./cloudSetups";
import type { RelayFailureReason } from "./coreClientRelay";
import type { NeutralRequest } from "./neutral";
import type { StorageArea } from "./tokenStore";

/** Longest wait for one test call, in milliseconds. */
export const TEST_DEADLINE_MS = 30000;

/** Colour the test image holds; the reply to the colour question must name it. */
const TEST_COLOUR = "red";

/** A 2x2 solid red PNG, base64 without a data: prefix. */
const RED_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==";

/** Warnings a result can carry: the reply is outside the format, or the entry cannot read images. */
export type LevelTestWarning = "format" | "no_images";

/** The outcome of one entry: ok, or the reason the entry did not answer. */
export type LevelTestOutcome = "ok" | RelayFailureReason;

/** One entry's test: which level, setup, model, outcome and warnings. Never holds a key. */
export interface LevelTestResult {
  level: CloudLevel;
  setupName: string;
  model: string;
  outcome: LevelTestOutcome;
  warnings: LevelTestWarning[];
}

/** The dependencies the test calls reach: the fetch and the host permission check. */
export type LevelTestDeps = Pick<CloudLevelDeps, "fetch" | "permissions">;

const QUICK_REQUEST: NeutralRequest = {
  v: 2,
  target: "cloud",
  task_class: "scan_classify",
  system: "Classify the text. Reply with one line: CLASS: area | topic",
  user: "Photosynthesis turns light energy into chemical energy in plants.",
  images: [],
  temperature: null,
  max_tokens: 60,
};

const STRONG_REQUEST: NeutralRequest = {
  v: 2,
  target: "cloud",
  task_class: "scan_extract",
  system:
    "Extract the block number and its concepts. Reply with two lines: BLOCK: number, then CONCEPT: field | field | field.",
  user: "Block 3 covers cell respiration: glycolysis, the Krebs cycle and electron transport.",
  images: [],
  temperature: null,
  max_tokens: 120,
};

const IMAGE_REQUEST: NeutralRequest = {
  v: 2,
  target: "cloud",
  task_class: "vision",
  system: "Name the colour of the image. Reply with one line: COLOR: name",
  user: "What colour is this image?",
  images: [{ media_type: "image/png", base64: RED_PNG_BASE64 }],
  temperature: null,
  max_tokens: 30,
};

/** Returns the value of the first line whose key (the text before its first colon) is key; null when none. */
function fieldOf(reply: string, key: string): string | null {
  for (const line of reply.split("\n")) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    if (line.slice(0, colon).trim() === key) return line.slice(colon + 1).trim();
  }
  return null;
}

/** True when value holds at least count non-empty fields separated by a vertical bar. */
function hasFields(value: string | null, count: number): boolean {
  if (value === null) return false;
  return value.split("|").filter((part) => part.trim() !== "").length >= count;
}

/** True when value is a whole number written in full. */
function isWholeNumber(value: string | null): boolean {
  return value !== null && value !== "" && Number.isInteger(Number(value));
}

type Probe = { request: NeutralRequest; wellFormed: (reply: string) => boolean };

const PROBES = {
  quick: { request: QUICK_REQUEST, wellFormed: (reply) => hasFields(fieldOf(reply, "CLASS"), 2) },
  strong: {
    request: STRONG_REQUEST,
    wellFormed: (reply) => isWholeNumber(fieldOf(reply, "BLOCK")) && hasFields(fieldOf(reply, "CONCEPT"), 3),
  },
} satisfies Record<CloudLevel, Probe>;

/** One call to the entry's provider with the given output limit field. */
function send(
  setup: CloudSetup,
  model: string,
  limitField: LimitField,
  request: NeutralRequest,
  deps: LevelTestDeps,
): Promise<AdapterOutcome> {
  return adaptersByKind[setup.kind].call(
    request,
    { baseUrl: setup.baseUrl, model, key: setup.apiKey, limitField },
    deps.fetch,
    AbortSignal.timeout(TEST_DEADLINE_MS),
    { omitTemperature: true },
  );
}

/** Sends the request; when the provider rejects the limit field, asks once more with max_completion_tokens. */
async function sendWithLimit(
  setup: CloudSetup,
  entry: LevelEntry,
  request: NeutralRequest,
  deps: LevelTestDeps,
): Promise<{ outcome: AdapterOutcome; limitField: LimitField }> {
  const first = await send(setup, entry.model, entry.limitField, request, deps);
  if (first.kind !== "failure" || first.limitFieldRejected !== true) return { outcome: first, limitField: entry.limitField };
  const second = await send(setup, entry.model, "max_completion_tokens", request, deps);
  return second.kind === "ok"
    ? { outcome: second, limitField: "max_completion_tokens" }
    : { outcome: second, limitField: entry.limitField };
}

/**
 * Asks the colour question. readsImages is true for the right colour, false for a wrong colour (no COLOR line
 * counts as wrong) or a refused request, and null when the call failed for another reason.
 */
async function probeImages(
  setup: CloudSetup,
  entry: LevelEntry,
  limitField: LimitField,
  deps: LevelTestDeps,
): Promise<boolean | null> {
  const outcome = await send(setup, entry.model, limitField, IMAGE_REQUEST, deps);
  if (outcome.kind === "ok") return fieldOf(outcome.text, "COLOR")?.toLowerCase() === TEST_COLOUR;
  if (outcome.reason === "model_rejected" || outcome.status === 400) return false;
  return null;
}

/** Tests one entry: permission, then the level's task, then the colour question on Strong. */
async function testEntry(
  level: CloudLevel,
  entry: LevelEntry,
  setups: CloudSetups,
  area: StorageArea,
  deps: LevelTestDeps,
): Promise<LevelTestResult> {
  const setup = setups.setups.find((candidate) => candidate.id === entry.setupId);
  if (setup === undefined) return { level, setupName: entry.setupId, model: entry.model, outcome: "no_key", warnings: [] };
  const pattern = cloudOriginPattern(setup.baseUrl);
  const granted = pattern !== null && (await deps.permissions.contains({ origins: [pattern] }));
  if (!granted) return { level, setupName: setup.name, model: entry.model, outcome: "permission_missing", warnings: [] };

  const probe = PROBES[level];
  const { outcome, limitField } = await sendWithLimit(setup, entry, probe.request, deps);
  const warnings: LevelTestWarning[] = [];
  let readsImages = entry.readsImages;
  if (outcome.kind === "ok") {
    if (!probe.wellFormed(outcome.text)) warnings.push("format");
    if (level === "strong") {
      const imageReads = await probeImages(setup, entry, limitField, deps);
      readsImages = imageReads ?? readsImages;
      if (imageReads === false) warnings.push("no_images");
    }
  }
  await saveEntryTraits(area, level, entry.setupId, entry.model, { limitField, readsImages });
  return {
    level,
    setupName: setup.name,
    model: entry.model,
    outcome: outcome.kind === "ok" ? "ok" : relayReasonOf(outcome),
    warnings,
  };
}

/**
 * Tests every entry of both levels, quick first, in list order. A failed entry does not stop the next one.
 * The traits learned for each entry are written with saveEntryTraits.
 */
export async function testLevels(
  setups: CloudSetups,
  area: StorageArea,
  deps: LevelTestDeps,
): Promise<LevelTestResult[]> {
  const results: LevelTestResult[] = [];
  for (const level of CLOUD_LEVELS) {
    for (const entry of setups.levels[level]) {
      results.push(await testEntry(level, entry, setups, area, deps));
    }
  }
  return results;
}
