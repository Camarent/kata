// @ts-nocheck
import { afterEach, describe, expect, it, vi } from "vitest";
import { bootPanel, type PanelChromeLike } from "../src/sidepanelBoot";
import type { PanelMessage, PanelReply } from "../src/messages";
import type { StorageArea } from "../src/tokenStore";
import { EXAM_MODE_KEY } from "../src/examMode";
import { EXAM_MODE_TEXT } from "../src/ui/strings";

const signedIn = { baseUrl: "http://localhost:8000" };
/** OIDC tokens of a signed-in panel: without them the boot shows the sign-in form. */
const oidcTokens = { accessToken: "acc", refreshToken: "ref", expiresAt: Date.now() + 3600_000 };

/** In-memory storage area with the StorageArea shape. */
function memoryArea(initial: Record<string, unknown> = {}): StorageArea {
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
 * Fake chrome for the exam mode flow: `handle` answers each panel message; every other panel message
 * gets an ok reply. `fire` runs the storage.onChanged listeners (the exam-mode flag changed).
 */
function examFlowChrome(handle: (message: PanelMessage) => Promise<PanelReply> | PanelReply) {
  const listeners: Array<(changes: Record<string, { newValue?: unknown }>) => void> = [];
  const sendMessage = vi.fn(async (message: PanelMessage): Promise<PanelReply> => handle(message));
  const api: PanelChromeLike = {
    runtime: { sendMessage },
    storage: {
      local: memoryArea({ "kata.session": signedIn, "kata.oidc": oidcTokens }),
      onChanged: { addListener: (listener) => void listeners.push(listener) },
    },
    permissions: {
      request: vi.fn(async () => true),
      remove: vi.fn(async () => true),
      onRemoved: { addListener: () => undefined },
    },
  };
  const fire = (changes: Record<string, { newValue?: unknown }>) => listeners.forEach((listener) => listener(changes));
  return { api, sendMessage, fire };
}

/** Background that keeps exam mode in `on`: start turns it on, end turns it off; `extra` answers other messages. */
function examBackground(on: { value: boolean }, extra: (message: PanelMessage) => PanelReply | undefined = () => undefined) {
  return (message: PanelMessage): PanelReply => {
    if (message.type === "panel:examMode:state") return { ok: true, data: on.value ? { sessionId: "7" } : null };
    if (message.type === "panel:examMode:start") on.value = true;
    if (message.type === "panel:examMode:end") on.value = false;
    return extra(message) ?? { ok: true };
  };
}

const PROPOSALS: PanelReply = {
  ok: true,
  data: [{ key: "k1", concept_id: 1, topic_id: null, name: "Loops", decision: null }],
};

describe("exam mode flow in the settings tab", () => {
  let root: HTMLElement;

  afterEach(() => {
    root?.remove();
  });

  function mountPoint(): HTMLElement {
    root = document.createElement("main");
    root.id = "panel";
    document.body.append(root);
    return root;
  }

  const switchButton = (): HTMLElement | null => root.querySelector<HTMLElement>("wa-switch.exam-mode-switch");

  /** Boots the panel; the exam switch shows on the Scan tab, which the panel opens first. */
  async function openSettings(chrome: ReturnType<typeof examFlowChrome>) {
    await bootPanel(mountPoint(), chrome.api);
    await vi.waitFor(() => expect(switchButton()).not.toBeNull());
  }

  /** Ends exam mode from the switch and waits for the result screen. */
  async function endExam() {
    switchButton()!.click();
    await vi.waitFor(() => expect(root.querySelector(".em-result")).not.toBeNull());
  }

  /** Fills the result screen (passed, nothing else) and presses Save. */
  async function saveResult() {
    root.querySelector<HTMLInputElement>('input[name="passed"][value="passed"]')!.click();
    root.querySelector<HTMLButtonElement>(".em-result-save")!.click();
  }

  it("the end click shows the result screen and fetches no proposals before it", async () => {
    const on = { value: true };
    const chrome = examFlowChrome(examBackground(on));
    await openSettings(chrome);
    await endExam();
    const types = chrome.sendMessage.mock.calls.map(([message]) => message.type);
    expect(types).toContain("panel:examMode:end");
    expect(types).not.toContain("panel:examMode:proposals");
  });

  it("a saved result sends saveResult, then shows the proposals from examMode:proposals", async () => {
    const on = { value: true };
    const chrome = examFlowChrome(examBackground(on, (message) => (message.type === "panel:examMode:proposals" ? PROPOSALS : undefined)));
    await openSettings(chrome);
    await endExam();
    await saveResult();
    await vi.waitFor(() => expect(root.querySelector(".em-proposals")).not.toBeNull());
    expect(root.querySelector(".em-prop-name")?.textContent).toBe("Loops");
    expect(chrome.sendMessage.mock.calls.map(([message]) => message.type)).toEqual(
      expect.arrayContaining(["panel:examMode:saveResult", "panel:examMode:proposals"]),
    );
  });

  it("confirm sends panel:examMode:confirm for the row and marks it confirmed", async () => {
    const on = { value: true };
    const chrome = examFlowChrome(examBackground(on, (message) => (message.type === "panel:examMode:proposals" ? PROPOSALS : undefined)));
    await openSettings(chrome);
    await endExam();
    await saveResult();
    await vi.waitFor(() => expect(root.querySelector(".em-prop-confirm")).not.toBeNull());
    root.querySelector<HTMLButtonElement>(".em-prop-confirm")!.click();
    await vi.waitFor(() => expect(root.querySelector(".em-prop-confirmed")).not.toBeNull());
    expect(chrome.sendMessage).toHaveBeenCalledWith({ type: "panel:examMode:confirm", key: "k1" });
  });

  it("dismiss sends panel:examMode:dismiss for the row", async () => {
    const on = { value: true };
    const chrome = examFlowChrome(examBackground(on, (message) => (message.type === "panel:examMode:proposals" ? PROPOSALS : undefined)));
    await openSettings(chrome);
    await endExam();
    await saveResult();
    await vi.waitFor(() => expect(root.querySelector(".em-prop-dismiss")).not.toBeNull());
    root.querySelector<HTMLButtonElement>(".em-prop-dismiss")!.click();
    await vi.waitFor(() => expect(root.querySelector(".em-prop-dismissed")).not.toBeNull());
    expect(chrome.sendMessage).toHaveBeenCalledWith({ type: "panel:examMode:dismiss", key: "k1" });
  });

  it("a 409 on proposals shows nothing and is not retried", async () => {
    const on = { value: true };
    const conflict: PanelReply = { ok: false, error: "core answered HTTP 409", status: 409, code: "session_open" };
    const chrome = examFlowChrome(examBackground(on, (message) => (message.type === "panel:examMode:proposals" ? conflict : undefined)));
    await openSettings(chrome);
    await endExam();
    await saveResult();
    // The settings home comes back with no exam switch (it shows on the Scan tab only) and no proposals screen.
    await vi.waitFor(() => expect(root.querySelector(".settings-home")).not.toBeNull());
    expect(switchButton()).toBeNull();
    expect(root.querySelector(".em-proposals")).toBeNull();
    const proposalCalls = chrome.sendMessage.mock.calls.filter(([message]) => message.type === "panel:examMode:proposals");
    expect(proposalCalls).toHaveLength(1);
  });

  it("core unreachable on start shows the core message and leaves exam mode off", async () => {
    const on = { value: false };
    const chrome = examFlowChrome((message) => {
      if (message.type === "panel:examMode:start") throw new Error("Failed to fetch");
      return examBackground(on)(message);
    });
    await openSettings(chrome);
    switchButton()!.click();
    await vi.waitFor(() => expect(root.querySelector(".status")?.textContent).toBe(EXAM_MODE_TEXT.errorCore));
    expect(switchButton()?.getAttribute("aria-checked")).toBe("false");
  });

  it("a start that succeeds after a failed one clears the core message", async () => {
    const on = { value: false };
    let failStart = true;
    const chrome = examFlowChrome((message) => {
      if (message.type === "panel:examMode:start" && failStart) throw new Error("Failed to fetch");
      return examBackground(on)(message);
    });
    await openSettings(chrome);
    switchButton()!.click();
    await vi.waitFor(() => expect(root.querySelector(".status")?.textContent).toBe(EXAM_MODE_TEXT.errorCore));
    failStart = false;
    switchButton()!.click();
    await vi.waitFor(() => expect(switchButton()?.getAttribute("aria-checked")).toBe("true"));
    // The Scan tab keeps an empty status line when no error is set: the core message is gone.
    expect(root.querySelector(".status")?.textContent ?? "").toBe("");
  });

  it("a storage change fired during the user's end does not show the idle message", async () => {
    const on = { value: true };
    const chrome = examFlowChrome((message) => {
      if (message.type === "panel:examMode:end") {
        // The flag flips and storage reports it while the end is still in flight.
        on.value = false;
        chrome.fire({ [EXAM_MODE_KEY]: { newValue: undefined } });
      }
      return examBackground(on)(message);
    });
    await openSettings(chrome);
    await endExam();
    root.querySelector<HTMLButtonElement>(".em-result-done")!.click();
    await vi.waitFor(() => expect(root.querySelector(".settings-home")).not.toBeNull());
    root.querySelector<HTMLElement>("nav.tabs wa-tab.tab-scan")!.click();
    await vi.waitFor(() => expect(switchButton()).not.toBeNull());
    expect(root.querySelector(".status")?.textContent ?? "").toBe("");
  });

  it("a refused end keeps the switch on and shows no result screen", async () => {
    const on = { value: true };
    const chrome = examFlowChrome((message) => {
      if (message.type === "panel:examMode:end") return { ok: false, error: "500" };
      return examBackground(on)(message);
    });
    await openSettings(chrome);
    switchButton()!.click();
    await vi.waitFor(() =>
      expect(chrome.sendMessage.mock.calls.map(([m]) => m.type)).toContain("panel:examMode:end"),
    );
    // Let the end handler finish its re-read and redraw.
    await vi.waitFor(() => expect(chrome.sendMessage.mock.calls.filter(([m]) => m.type === "panel:examMode:state").length).toBeGreaterThan(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(root.querySelector(".em-result")).toBeNull();
    expect(switchButton()?.getAttribute("aria-checked")).toBe("true");
  });

  it("an idle-expired flag shows the idle message", async () => {
    const on = { value: true };
    const chrome = examFlowChrome(examBackground(on));
    await openSettings(chrome);
    expect(switchButton()?.getAttribute("aria-checked")).toBe("true");
    on.value = false;
    chrome.fire({ [EXAM_MODE_KEY]: { newValue: undefined } });
    await vi.waitFor(() => expect(root.querySelector(".status")?.textContent).toBe(EXAM_MODE_TEXT.errorIdle));
  });
});
