import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootPanel, type PanelChromeLike } from "../src/sidepanelBoot";
import type { PanelMessage, PanelReply } from "../src/messages";
import type { StorageArea } from "../src/tokenStore";
import { LINK_PROBE_INTERVAL_MS } from "../src/config";
import { TEXT_COURSES_TAB } from "../src/ui/strings";
import { coreReply } from "./helpers/coreMocks";
import { linkProbe } from "../src/sidepanelLink";
import { clearPanelSession } from "../src/sidepanelHandlers";
import type { PanelState } from "../src/sidepanelState";

const OIDC_TOKENS = {
  accessToken: "acc",
  refreshToken: "ref",
  expiresAt: Date.now() + 3600_000,
};
const HEALTH_OK = {
  status: "ok",
  checks: { db: true, migrations: true },
  cloud_usage: {},
} as const;

/** In-memory storage area with the StorageArea shape. */
function memoryArea(initial: Record<string, unknown>): StorageArea {
  const items = new Map<string, unknown>(Object.entries(initial));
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

/**
 * A health answer: 200 with the kata document (typed through coreReply), or 503 with a failing one.
 * The 503 stays a raw Response: the route declares only the 200 document and status 200, so coreReply cannot type it.
 */
const health = (up: boolean): Response =>
  up
    ? coreReply("GET /v1/health/deep", HEALTH_OK)
    : new Response(JSON.stringify({ status: "fail", checks: { db: false } }), {
        status: 503,
      });

describe("panel server link probe", () => {
  let root: HTMLElement;
  let up: boolean;
  let network: boolean;
  let fetchFn: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(() => {
    vi.useFakeTimers();
    up = true;
    network = true;
    fetchFn = vi.fn<typeof fetch>(async () => {
      if (!network) throw new TypeError("network down");
      return health(up);
    });
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
    vi.useRealTimers();
  });

  async function boot(queue: unknown[] = [], extra: Record<string, unknown> = {}): Promise<void> {
    const reply: PanelReply = {
      ok: true,
      data: [{ conceptId: 5, label: "ser", state: null, evidence: "" }],
    };
    const api: PanelChromeLike = {
      runtime: { sendMessage: vi.fn(async (_m: PanelMessage) => reply) },
      storage: {
        local: memoryArea({
          "kata.session": { baseUrl: "http://localhost:8000" },
          "kata.oidc": OIDC_TOKENS,
          "kata.markQueue": queue,
          ...extra,
        }),
      },
      permissions: {
        request: async () => true,
        contains: async () => true,
        remove: async () => true,
        onRemoved: { addListener: () => undefined },
      },
      tabs: { query: async () => [] },
      fetchFn,
    };
    await bootPanel(root, api);
    await vi.advanceTimersByTimeAsync(0);
  }

  const scan = (): HTMLButtonElement | null =>
    root.querySelector<HTMLButtonElement>("button.scan-page");
  const indicator = (): string | undefined =>
    root.querySelector(".connind")?.getAttribute("aria-label") ?? undefined;
  const clickTab = async (name: string): Promise<void> => {
    root.querySelector(`.tab-${name}`)!.dispatchEvent(new MouseEvent("click"));
    await vi.advanceTimersByTimeAsync(0);
  };

  it("probes the deep health route on open; up leaves Scan on", async () => {
    await boot();
    expect(fetchFn).toHaveBeenCalledWith(
      "http://localhost:8000/v1/health/deep",
      expect.anything(),
    );
    expect(scan()?.disabled).toBe(false);
    expect(indicator()).toBeDefined();
  });

  it("down (non-2xx): Scan, Quiz and Generate are disabled, the unsynced count shows", async () => {
    up = false;
    await boot([{ kind: "topic", id: 1, state: "known" }]);
    expect(scan()?.disabled).toBe(true);
    expect(indicator()).toContain("1");
    await clickTab("review");
    expect(root.querySelector<HTMLButtonElement>("button.quiz")?.disabled).toBe(
      true,
    );
    await clickTab("tracks");
    const generate = [
      ...root.querySelectorAll<HTMLButtonElement>("section.courses-tab button"),
    ].find((b) => b.textContent === TEXT_COURSES_TAB[8]);
    expect(generate?.disabled).toBe(true);
  });

  it("a network error counts as down", async () => {
    network = false;
    await boot();
    expect(scan()?.disabled).toBe(true);
  });

  it("down then back up: the repeat timer re-enables Scan", async () => {
    up = false;
    await boot();
    expect(scan()?.disabled).toBe(true);
    up = true;
    await vi.advanceTimersByTimeAsync(LINK_PROBE_INTERVAL_MS);
    expect(scan()?.disabled).toBe(false);
  });

  it("Retry now re-runs the probe at once", async () => {
    up = false;
    await boot();
    up = true;
    const calls = fetchFn.mock.calls.length;
    root.querySelector(".retry-now")!.dispatchEvent(new MouseEvent("click"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchFn.mock.calls.length).toBe(calls + 1);
    expect(scan()?.disabled).toBe(false);
  });

  it("the first probe after boot draws the connection detail", async () => {
    await boot();
    expect(root.querySelector(".conn-detail")).not.toBeNull();
  });

  it("an unchanged probe answer does not redraw: the tab bar node stays", async () => {
    await boot();
    const tabs = root.querySelector("nav.tabs");
    const calls = fetchFn.mock.calls.length;
    await vi.advanceTimersByTimeAsync(LINK_PROBE_INTERVAL_MS);
    expect(fetchFn.mock.calls.length).toBeGreaterThan(calls);
    expect(root.querySelector("nav.tabs")).toBe(tabs);
  });

  it("unchanged answers over several ticks never redraw", async () => {
    await boot();
    const tabs = root.querySelector("nav.tabs");
    await vi.advanceTimersByTimeAsync(LINK_PROBE_INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(LINK_PROBE_INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(LINK_PROBE_INTERVAL_MS);
    expect(root.querySelector("nav.tabs")).toBe(tabs);
  });

  it("focus mode that expires with no storage event flips the focus button on the next probe", async () => {
    await boot([], { "kata.focusEndsAt": Date.now() + LINK_PROBE_INTERVAL_MS / 2 });
    const focusPressed = (): string | null | undefined =>
      root.querySelector(".focus-toggle")?.getAttribute("aria-pressed");
    expect(focusPressed()).toBe("true");
    await vi.advanceTimersByTimeAsync(LINK_PROBE_INTERVAL_MS);
    expect(focusPressed()).toBe("false");
  });

  it("the timer stops when the page closes", async () => {
    await boot();
    window.dispatchEvent(new Event("pagehide"));
    const calls = fetchFn.mock.calls.length;
    await vi.advanceTimersByTimeAsync(LINK_PROBE_INTERVAL_MS * 3);
    expect(fetchFn.mock.calls.length).toBe(calls);
  });
});

describe("linkProbe after the session was cleared", () => {
  it("a sign-in between ticks with an unchanged answer still redraws the cleared header", async () => {
    const state: PanelState = {
      session: { baseUrl: "http://localhost:8000" },
      status: { kind: "idle" },
    };
    const draw = vi.fn<() => void>();
    const fetchFn = vi.fn<typeof fetch>(async () => health(true));
    const probe = linkProbe({ state, area: memoryArea({}), draw, fetchFn });
    await probe.run();
    expect(draw).toHaveBeenCalledTimes(1);

    clearPanelSession(state);
    draw();
    state.session = { baseUrl: "http://localhost:8000" };
    await probe.run();

    expect(draw).toHaveBeenCalledTimes(3);
    expect(state.link).toEqual({ serverUp: true, unsynced: 0 });
  });
});
