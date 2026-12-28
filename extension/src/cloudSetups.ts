import { ANTHROPIC_BASE_URL, OPENAI_BASE_URL } from "./config";
import { isLoopbackHost } from "./loopbackHost";
import type { CloudKind } from "./neutral";
import type { StorageArea } from "./tokenStore";

/** Storage key holding every cloud setup and both level lists as one value. Local storage only, never synced. */
const CLOUD_SETUPS_STORAGE_KEY = "cloudSetups";

/** Storage key of the old single cloud key; dropOldCloudKey removes it. */
const OLD_CLOUD_KEY_STORAGE_KEY = "cloudKey";

/** Characters shown at the start of a masked key. */
const MASK_HEAD_CHARS = 7;

/** Characters shown at the end of a masked key. */
const MASK_TAIL_CHARS = 4;

/** Longest setup name, in characters. */
const MAX_SETUP_NAME_CHARS = 40;

/** Most entries one level list holds. */
export const MAX_LEVEL_ENTRIES = 2;

/** The two levels a setup entry can serve. */
export const CLOUD_LEVELS = ["quick", "strong"] as const;

/** Level name: quick or strong. */
export type CloudLevel = (typeof CLOUD_LEVELS)[number];

/** Request field that caps the output length. */
export const LIMIT_FIELDS = ["max_tokens", "max_completion_tokens"] as const;

/** Name of the request field that caps the output length. */
export type LimitField = (typeof LIMIT_FIELDS)[number];

/** Default model and API base URL per cloud kind. The anthropic model is the one the add-on's cloud test call names. */
export const KIND_DEFAULTS: Readonly<Record<CloudKind, { model: string; baseUrl: string }>> = {
  anthropic: { model: "claude-haiku-5-5", baseUrl: ANTHROPIC_BASE_URL },
  openai: { model: "gpt-4o-mini", baseUrl: OPENAI_BASE_URL },
};

/** A saved cloud setup. Never log apiKey. */
export interface CloudSetup {
  id: string;
  name: string;
  kind: CloudKind;
  baseUrl: string;
  apiKey: string;
}

/** A model of one setup in a level list, with the traits learned for it. */
export interface LevelEntry {
  setupId: string;
  model: string;
  limitField: LimitField;
  /** True or false once known; null while unknown. */
  readsImages: boolean | null;
}

/** A setup and model chosen for a level, before its traits are known. */
export interface LevelChoice {
  setupId: string;
  model: string;
}

/** The learned traits of one level entry. */
export interface EntryTraits {
  limitField: LimitField;
  readsImages: boolean | null;
}

/** All stored setups and the ordered entry list of each level. */
export interface CloudSetups {
  setups: CloudSetup[];
  levels: Record<CloudLevel, LevelEntry[]>;
}

/** Serialises the read-modify-write of the stored value: the panel and the relay can write in parallel. */
// shortcut: one promise chain for every storage area in this process; a second add-on profile would share it. Upgrade when a second storage area is wired.
let pendingWrite: Promise<void> = Promise.resolve();

/** Runs task after every earlier write has settled; a failed write does not block the writes behind it. */
function serialise<T>(task: () => Promise<T>): Promise<T> {
  const run = pendingWrite.then(task);
  pendingWrite = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** True when value is one of the known cloud kinds. */
function isCloudKind(value: unknown): value is CloudKind {
  return value === "anthropic" || value === "openai";
}

/** True when value is a non-null object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** The items of value when it is an array, or no items. */
function asList(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

/** True when value has the cloud setup shape. */
function isCloudSetup(value: unknown): value is CloudSetup {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    isCloudKind(value.kind) &&
    typeof value.baseUrl === "string" &&
    typeof value.apiKey === "string"
  );
}

/** True when value has the level entry shape. */
function isLevelEntry(value: unknown): value is LevelEntry {
  return (
    isRecord(value) &&
    typeof value.setupId === "string" &&
    typeof value.model === "string" &&
    (value.limitField === "max_tokens" ||
      value.limitField === "max_completion_tokens") &&
    (value.readsImages === true ||
      value.readsImages === false ||
      value.readsImages === null)
  );
}

/** The store with no setups and no entries. */
function emptyCloudSetups(): CloudSetups {
  return { setups: [], levels: { quick: [], strong: [] } };
}

/** The entries of one level that name a kept setup. Malformed entries and entries of missing setups are dropped. */
function parseEntries(
  value: unknown,
  setupIds: ReadonlySet<string>,
): LevelEntry[] {
  return asList(value)
    .filter(isLevelEntry)
    .filter((entry) => setupIds.has(entry.setupId));
}

/** Reads the stored value; malformed setups and entries are dropped. */
function parseCloudSetups(value: unknown): CloudSetups {
  if (!isRecord(value)) return emptyCloudSetups();
  const setups = asList(value.setups).filter(isCloudSetup);
  const setupIds = new Set(setups.map((setup) => setup.id));
  const levels = isRecord(value.levels) ? value.levels : {};
  return {
    setups,
    levels: {
      quick: parseEntries(levels.quick, setupIds),
      strong: parseEntries(levels.strong, setupIds),
    },
  };
}

/** Returns the stored setups and level lists, or empty lists when none is stored. Malformed items are dropped. */
export async function loadCloudSetups(area: StorageArea): Promise<CloudSetups> {
  const items = await area.get(CLOUD_SETUPS_STORAGE_KEY);
  return parseCloudSetups(items[CLOUD_SETUPS_STORAGE_KEY]);
}

/** Writes the whole store as one storage value. */
async function writeCloudSetups(
  area: StorageArea,
  store: CloudSetups,
): Promise<void> {
  await area.set({ [CLOUD_SETUPS_STORAGE_KEY]: store });
}

/** Parses value as an absolute URL, or returns null. */
function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/**
 * Throws when the key must not be saved. Anthropic: a non-empty key and an https base URL.
 * OpenAI: https, or http to a loopback host only; an empty key only for a loopback host.
 * Messages never carry the key.
 */
export function checkCloudSettings(
  kind: CloudKind,
  apiKey: string,
  baseUrl: string,
): void {
  const url = parseUrl(baseUrl);
  if (kind === "anthropic") {
    if (apiKey === "")
      throw new Error("cloud key is empty; enter the Anthropic key to save");
    if (url?.protocol !== "https:")
      throw new Error(
        "cloud base URL must be an https URL; the key is not saved",
      );
    return;
  }
  if (url === null || (url.protocol !== "https:" && url.protocol !== "http:")) {
    throw new Error(
      "cloud base URL must be an http or https URL; the key is not saved",
    );
  }
  const loopback = isLoopbackHost(url.hostname);
  if (url.protocol === "http:" && !loopback) {
    throw new Error(
      "cloud base URL must be https unless it is a loopback host; the key is not saved",
    );
  }
  if (apiKey === "" && !loopback)
    throw new Error("cloud key is empty; enter the OpenAI key to save");
}

/** Throws when name is empty, too long, or another setup already has it (case ignored). */
function checkSetupName(
  name: string,
  id: string,
  setups: readonly CloudSetup[],
): void {
  if (name === "")
    throw new Error("setup name is empty; enter a name to save");
  if ([...name].length > MAX_SETUP_NAME_CHARS)
    throw new Error(
      `setup name is over ${MAX_SETUP_NAME_CHARS} characters; shorten it to save`,
    );
  const lower = name.toLowerCase();
  if (setups.some((setup) => setup.id !== id && setup.name.toLowerCase() === lower))
    throw new Error("another setup already has this name; choose another name");
}

/** The origin of baseUrl, or undefined when it is not an absolute URL. */
function originOf(baseUrl: string): string | undefined {
  return parseUrl(baseUrl)?.origin;
}

/**
 * The key an edited setup is saved with. An empty key keeps the stored key only while kind and
 * origin are unchanged. A stored key is never carried to a new kind or origin: the save refuses.
 */
function resolveApiKey(
  setup: CloudSetup,
  existing: CloudSetup | undefined,
): string {
  if (setup.apiKey !== "" || existing === undefined || existing.apiKey === "")
    return setup.apiKey;
  const sameTarget =
    existing.kind === setup.kind &&
    originOf(existing.baseUrl) === originOf(setup.baseUrl);
  if (sameTarget) return existing.apiKey;
  throw new Error(
    "setup kind or address changed; enter the key again to save",
  );
}

/** Traits of an entry that no longer fit its setup after a kind or address change. */
const UNKNOWN_TRAITS: EntryTraits = { limitField: "max_tokens", readsImages: null };

/**
 * Adds the setup, or replaces the setup with the same id. Throws when the setup must not be saved.
 * A kind or address change resets the learned traits of the setup's entries.
 */
export function saveSetup(area: StorageArea, setup: CloudSetup): Promise<void> {
  return serialise(async () => {
    const store = await loadCloudSetups(area);
    const name = setup.name.trim();
    checkSetupName(name, setup.id, store.setups);
    const existing = store.setups.find((item) => item.id === setup.id);
    const apiKey = resolveApiKey(setup, existing);
    checkCloudSettings(setup.kind, apiKey, setup.baseUrl);
    const saved: CloudSetup = {
      id: setup.id,
      name,
      kind: setup.kind,
      baseUrl: setup.baseUrl,
      apiKey,
    };
    const setups =
      existing === undefined
        ? [...store.setups, saved]
        : store.setups.map((item) => (item.id === setup.id ? saved : item));
    const targetChanged =
      existing !== undefined &&
      (existing.kind !== setup.kind || existing.baseUrl !== setup.baseUrl);
    const levels = targetChanged
      ? resetLevelTraits(store, setup.id)
      : store.levels;
    await writeCloudSetups(area, { setups, levels });
  });
}

/** The level lists with the traits of setupId's entries reset. */
function resetLevelTraits(
  store: CloudSetups,
  setupId: string,
): CloudSetups["levels"] {
  const reset = (entries: readonly LevelEntry[]): LevelEntry[] =>
    entries.map((entry) =>
      entry.setupId === setupId ? { ...entry, ...UNKNOWN_TRAITS } : entry,
    );
  return { quick: reset(store.levels.quick), strong: reset(store.levels.strong) };
}

/**
 * Stores the ordered entries of one level. An entry whose setup and model were already in the
 * level keeps its traits. Throws on more than MAX_LEVEL_ENTRIES, an unknown setup, an empty model,
 * or the same setup and model twice.
 */
export function saveLevel(
  area: StorageArea,
  level: CloudLevel,
  choices: readonly LevelChoice[],
): Promise<void> {
  return serialise(async () => {
    if (choices.length > MAX_LEVEL_ENTRIES)
      throw new Error(
        `a level holds at most ${MAX_LEVEL_ENTRIES} entries; remove one to save`,
      );
    const store = await loadCloudSetups(area);
    const entries: LevelEntry[] = [];
    for (const choice of choices) {
      const model = choice.model.trim();
      if (model === "") throw new Error("entry model is empty; enter a model to save");
      if (!store.setups.some((setup) => setup.id === choice.setupId))
        throw new Error("entry names a setup that is not saved; pick a saved setup");
      if (entries.some((entry) => entry.setupId === choice.setupId && entry.model === model))
        throw new Error("the same setup and model appear twice in one level");
      const kept = store.levels[level].find(
        (entry) => entry.setupId === choice.setupId && entry.model === model,
      );
      entries.push({
        setupId: choice.setupId,
        model,
        ...(kept === undefined ? UNKNOWN_TRAITS : kept),
      });
    }
    await writeCloudSetups(area, {
      setups: store.setups,
      levels: { ...store.levels, [level]: entries },
    });
  });
}

/**
 * The store as the level lists show it, for a test run: each level holds the rows as shown, in order,
 * with the traits of a stored entry that has the same setup and model. A row with an empty model is not
 * sent, so it is left out. Nothing is written.
 */
export function storeAsShown(
  store: CloudSetups,
  lists: readonly { readonly level: CloudLevel; readonly rows: readonly LevelChoice[] }[],
): CloudSetups {
  const shownEntries = (level: CloudLevel): LevelEntry[] =>
    (lists.find((draft) => draft.level === level)?.rows ?? [])
      .map((row) => ({ setupId: row.setupId, model: row.model.trim() }))
      .filter((row) => row.model !== "")
      .map(({ setupId, model }) => {
        const kept = store.levels[level].find(
          (entry) => entry.setupId === setupId && entry.model === model,
        );
        return { setupId, model, ...(kept === undefined ? UNKNOWN_TRAITS : kept) };
      });
  return {
    setups: store.setups,
    levels: { quick: shownEntries("quick"), strong: shownEntries("strong") },
  };
}

/**
 * Removes the setup and its entries from both level lists in one write.
 * Returns the levels that lost an entry.
 */
export function deleteSetup(
  area: StorageArea,
  setupId: string,
): Promise<CloudLevel[]> {
  return serialise(async () => {
    const store = await loadCloudSetups(area);
    const lost: CloudLevel[] = [];
    const levels = { ...store.levels };
    for (const level of CLOUD_LEVELS) {
      const kept = store.levels[level].filter((entry) => entry.setupId !== setupId);
      if (kept.length < store.levels[level].length) lost.push(level);
      levels[level] = kept;
    }
    await writeCloudSetups(area, {
      setups: store.setups.filter((setup) => setup.id !== setupId),
      levels,
    });
    return lost;
  });
}

/**
 * Writes limitField and readsImages of the entry with this level, setup and model.
 * Writes nothing when that entry is no longer in the level.
 */
export function saveEntryTraits(
  area: StorageArea,
  level: CloudLevel,
  setupId: string,
  model: string,
  traits: EntryTraits,
): Promise<void> {
  return serialise(async () => {
    const store = await loadCloudSetups(area);
    const found = store.levels[level].some(
      (entry) => entry.setupId === setupId && entry.model === model,
    );
    if (!found) return;
    const entries = store.levels[level].map((entry) =>
      entry.setupId === setupId && entry.model === model
        ? { ...entry, ...traits }
        : entry,
    );
    await writeCloudSetups(area, {
      setups: store.setups,
      levels: { ...store.levels, [level]: entries },
    });
  });
}

/** Removes the old single cloud key. Reads nothing from it. */
export async function dropOldCloudKey(area: StorageArea): Promise<void> {
  await area.remove(OLD_CLOUD_KEY_STORAGE_KEY);
}

/** Shows the first 7 and last 4 characters of a key. Keys of 11 characters or fewer show no part of the key. */
export function maskKey(key: string): string {
  if (key.length <= MASK_HEAD_CHARS + MASK_TAIL_CHARS) return "***";
  return `${key.slice(0, MASK_HEAD_CHARS)}...${key.slice(-MASK_TAIL_CHARS)}`;
}
