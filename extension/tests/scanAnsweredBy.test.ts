import { describe, expect, it, vi } from "vitest";
import type { AnsweredRecord, FailedRecord, AnsweredByLevels } from "../src/answeredBy";
import { answeredByStorageKey } from "../src/answeredBy";
import { bootPanel, type OriginsRequest, type PanelChromeLike } from "../src/sidepanelBoot";
import type { PanelState } from "../src/sidepanelState";
import type { PanelReply } from "../src/messages";
import type { PanelHandlers } from "../src/types";
import type { StorageArea } from "../src/tokenStore";
import type { UserTabApi } from "../src/panelFallback";
import { renderScanTab } from "../src/sidepanelViews";

const handlers = { onScan: vi.fn() } as unknown as PanelHandlers;

const session = { baseUrl: "http://localhost:8000" };

const CLAUDE_ANSWER: AnsweredRecord = { kind: "answered", setupName: "Claude", model: "claude-haiku-5-5", at: 1000, because: null };

const FAILED_ANSWER: FailedRecord = {
  kind: "failed",
  tries: [{ setupName: "DeepSeek", model: "deepseek-chat", reason: "key_rejected" }],
  at: 2000,
};

function stateWith(answeredBy?: AnsweredByLevels): PanelState {
  return {
    session,
    status: { kind: "idle" },
    ...(answeredBy === undefined ? {} : { answeredBy }),
  };
}

describe("scan tab answered-by line", () => {
  it("shows one line per cloud level that has a stored answer, quick first", () => {
    const tab = renderScanTab(stateWith({ strong: FAILED_ANSWER, quick: CLAUDE_ANSWER }), handlers);
    const lines = [...tab.querySelectorAll("p.answered-by")].map((line) => line.textContent);
    expect(lines).toEqual([
      "Quick: answered by Claude (claude-haiku-5-5).",
      "Strong: no answer. DeepSeek rejected its key.",
    ]);
  });

  it("shows no answered-by line when nothing is stored", () => {
    const tab = renderScanTab(stateWith({}), handlers);
    expect(tab.querySelector("p.answered-by")).toBeNull();
  });

  it("shows no answered-by line before the answers are loaded", () => {
    const tab = renderScanTab(stateWith(), handlers);
    expect(tab.querySelector("p.answered-by")).toBeNull();
  });
});

/** In-memory storage area with the StorageArea shape. */
function memoryArea(): StorageArea {
  const items = new Map<string, unknown>();
  return {
    async get(key) {
      return items.has(key) ? { [key]: items.get(key) } : {};
    },
    async set(values) {
      for (const [key, value] of Object.entries(values)) items.set(key, value);
    },
    async remove(key) {
      items.delete(key);
    },
  };
}

/** Fake chrome for a signed-in panel with the given local storage; `fire` runs the storage.onChanged listeners. */
function signedInChrome(area: StorageArea) {
  const listeners: Array<(changes: Record<string, { newValue?: unknown }>) => void> = [];
  const permissions = {
    request: vi.fn(async (_request: OriginsRequest) => true),
    contains: vi.fn(async (_request: OriginsRequest) => true),
    remove: vi.fn(async (_request: OriginsRequest) => true),
    onRemoved: { addListener: vi.fn() },
  };
  const tabs: UserTabApi["tabs"] = { query: async () => [] };
  const api: PanelChromeLike = {
    runtime: { sendMessage: vi.fn(async (): Promise<PanelReply> => ({ ok: true, data: null })) },
    storage: { local: area, onChanged: { addListener: (listener) => void listeners.push(listener) } },
    permissions,
    tabs,
  };
  const fire = (changes: Record<string, { newValue?: unknown }>) => listeners.forEach((listener) => listener(changes));
  return { api, fire };
}

describe("panel boot answered-by lines", () => {
  const signedIn = { "kata.session": session, "kata.oidc": { accessToken: "acc", refreshToken: "ref", expiresAt: Date.now() + 3600_000 } };

  function mountPoint(): HTMLElement {
    const root = document.createElement("main");
    root.id = "panel";
    document.body.append(root);
    return root;
  }

  it("boot shows the stored answered-by lines on the Scan tab", async () => {
    const area = memoryArea();
    await area.set({ ...signedIn, [answeredByStorageKey("quick")]: CLAUDE_ANSWER });
    const { api } = signedInChrome(area);
    const root = mountPoint();
    await bootPanel(root, api);
    expect(root.querySelectorAll("p.answered-by")).toHaveLength(1);
    root.remove();
  });

  it("a stored answered-by change redraws the Scan tab with the new line", async () => {
    const area = memoryArea();
    await area.set({ ...signedIn });
    const { api, fire } = signedInChrome(area);
    const root = mountPoint();
    await bootPanel(root, api);
    expect(root.querySelector("p.answered-by")).toBeNull();
    await area.set({ [answeredByStorageKey("strong")]: FAILED_ANSWER });
    fire({ [answeredByStorageKey("strong")]: { newValue: FAILED_ANSWER } });
    await vi.waitFor(() => expect(root.querySelector("p.answered-by")?.textContent).toBe("Strong: no answer. DeepSeek rejected its key."));
    root.remove();
  });

  it("a change under another storage key does not re-read the answered-by records", async () => {
    const area = memoryArea();
    await area.set({ ...signedIn });
    const { api, fire } = signedInChrome(area);
    const root = mountPoint();
    await bootPanel(root, api);
    const getSpy = vi.spyOn(area, "get");
    fire({ "kata.theme": { newValue: "dark" } });
    await Promise.resolve();
    const readKeys = getSpy.mock.calls.map((call) => call[0]);
    expect(readKeys).not.toContain(answeredByStorageKey("quick"));
    root.remove();
  });
});
