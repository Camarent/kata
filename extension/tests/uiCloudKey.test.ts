import { describe, expect, it, vi } from "vitest";
import { OPENAI_BASE_URL } from "../src/config";
import { KIND_DEFAULTS } from "../src/cloudKey";
import type { AddonModelUsage } from "../src/coreClientUsage";
import {
  EMPTY_CLOUD_KEY_VIEW,
  renderCloudKeySettings,
  type CloudKeyDraft,
  type CloudKeyHandlers,
  type CloudKeyView,
} from "../src/ui/panel/CloudKeyForm";
import { TEXT_CLOUD_KEY } from "../src/ui/strings";

/** Handlers that record nothing unless a test replaces one: the render tests only read the DOM. */
function noopHandlers(): CloudKeyHandlers {
  return {
    onOpen: () => Promise.resolve(),
    onSave: () => Promise.resolve(false),
    onTest: () => Promise.resolve(),
    onClear: () => Promise.resolve(),
    onBack: () => {},
  };
}

const ONE_USAGE: AddonModelUsage[] = [
  { model: "claude-x", input_tokens: 12, output_tokens: 7, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, calls: 2 },
];

/** Renders the page for a view and returns its root element. */
function render(view: CloudKeyView | undefined, handlers: CloudKeyHandlers = noopHandlers()): HTMLElement {
  return renderCloudKeySettings(view, handlers);
}

/** Waits for Preact to apply the state changes of the last event: its redraw is queued, not synchronous. */
function flushRedraw(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Selects a value in a select and fires the change event the browser fires. */
function choose(select: HTMLSelectElement | null, value: string): void {
  if (select === null) throw new Error("select missing");
  select.value = value;
  select.dispatchEvent(new Event("change"));
}

function selectOf(root: HTMLElement, className: string): HTMLSelectElement | null {
  return root.querySelector<HTMLSelectElement>(`select.${className}`);
}

function inputOf(root: HTMLElement, className: string): HTMLInputElement | null {
  return root.querySelector<HTMLInputElement>(`input.${className}`);
}

describe("renderCloudKeySettings", () => {
  it("shows the masked key and never the raw key text", () => {
    const root = render({ ...EMPTY_CLOUD_KEY_VIEW, masked: "sk-ant-...1234" });
    expect(root.textContent).toContain("sk-ant-...1234");
    expect(root.textContent).not.toContain("SECRETKEY");
  });

  it("shows no stored key line when no key is saved", () => {
    const root = render({ ...EMPTY_CLOUD_KEY_VIEW, masked: null });
    expect(root.textContent).toContain(TEXT_CLOUD_KEY.none);
  });

  it("shows the engine status line from the view data", () => {
    const line = `${TEXT_CLOUD_KEY.engineStatusLast} ${TEXT_CLOUD_KEY.engineStatusLocal}`;
    const root = render({ ...EMPTY_CLOUD_KEY_VIEW, engineStatus: line });
    expect(root.querySelector("p.cloud-key-engine-status")?.textContent).toBe(line);
  });

  it("shows the no call yet line by default", () => {
    const root = render(EMPTY_CLOUD_KEY_VIEW);
    expect(root.querySelector("p.cloud-key-engine-status")?.textContent).toBe(TEXT_CLOUD_KEY.engineStatusNone);
  });

  it("labels the password field and states where the key is stored", () => {
    const root = render(undefined);
    const input = root.querySelector<HTMLInputElement>("input.cloud-key-input");
    expect(input?.type).toBe("password");
    expect(input?.getAttribute("aria-label")).toBe(TEXT_CLOUD_KEY.label);
    expect(root.textContent).toContain(TEXT_CLOUD_KEY.storage);
  });

  it("shows one usage line per add-on model", () => {
    const root = render({ ...EMPTY_CLOUD_KEY_VIEW, usage: ONE_USAGE });
    const rows = root.querySelectorAll("li.cloud-key-usage-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toBe("claude-x: 12 input, 7 output tokens");
  });

  it("shows no usage section for an empty list", () => {
    const root = render(EMPTY_CLOUD_KEY_VIEW);
    expect(root.querySelector("section.cloud-key-usage")).toBeNull();
  });

  it("calls onBack from the back button", () => {
    const onBack = vi.fn();
    const root = render(undefined, { ...noopHandlers(), onBack });
    root.querySelector<HTMLButtonElement>("button.cloud-key-back")?.click();
    expect(onBack).toHaveBeenCalledOnce();
  });
});

describe("renderCloudKeySettings provider fields", () => {
  it("offers both provider kinds and selects the saved one", () => {
    const root = render({
      ...EMPTY_CLOUD_KEY_VIEW,
      settings: { ...EMPTY_CLOUD_KEY_VIEW.settings, kind: "openai", model: "gpt-4o-mini", baseUrl: OPENAI_BASE_URL },
    });
    const kind = selectOf(root, "cloud-key-kind");
    expect(Array.from(kind?.options ?? [], (option) => option.value)).toEqual(["anthropic", "openai"]);
    expect(kind?.value).toBe("openai");
  });

  it("prefills the model and base URL from the saved settings", () => {
    const root = render({
      ...EMPTY_CLOUD_KEY_VIEW,
      settings: { ...EMPTY_CLOUD_KEY_VIEW.settings, model: "claude-x", baseUrl: "https://proxy.example/v1" },
    });
    expect(inputOf(root, "cloud-key-model")?.value).toBe("claude-x");
    expect(inputOf(root, "cloud-key-base-url")?.value).toBe("https://proxy.example/v1");
  });

  it("offers the three engine orders and selects the saved one", () => {
    const root = render({
      ...EMPTY_CLOUD_KEY_VIEW,
      settings: { ...EMPTY_CLOUD_KEY_VIEW.settings, engineOrder: "local" },
    });
    const order = selectOf(root, "cloud-key-engine-order");
    expect(Array.from(order?.options ?? [], (option) => option.value)).toEqual(["auto", "local", "cloud"]);
    expect(order?.value).toBe("local");
  });

  it("fills the default model and base URL when the provider changes", async () => {
    const root = render(EMPTY_CLOUD_KEY_VIEW);
    choose(selectOf(root, "cloud-key-kind"), "openai");
    await flushRedraw();
    expect(inputOf(root, "cloud-key-model")?.value).toBe(KIND_DEFAULTS.openai.model);
    expect(inputOf(root, "cloud-key-base-url")?.value).toBe(OPENAI_BASE_URL);
  });

  it("saves the chosen settings with the typed key", async () => {
    const onSave = vi.fn((_draft: CloudKeyDraft) => Promise.resolve(false));
    const root = render(EMPTY_CLOUD_KEY_VIEW, { ...noopHandlers(), onSave });
    choose(selectOf(root, "cloud-key-kind"), "openai");
    await flushRedraw();
    choose(selectOf(root, "cloud-key-engine-order"), "cloud");
    await flushRedraw();
    const key = inputOf(root, "cloud-key-input");
    if (key === null) throw new Error("key input missing");
    key.value = "sk-test-VALUE";
    root.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(onSave).toHaveBeenCalledWith({
      apiKey: "sk-test-VALUE",
      kind: "openai",
      model: KIND_DEFAULTS.openai.model,
      baseUrl: OPENAI_BASE_URL,
      engineOrder: "cloud",
    });
  });

  it("clears the typed key after a saved key", async () => {
    const onSave = vi.fn((_draft: CloudKeyDraft) => Promise.resolve(true));
    const root = render(EMPTY_CLOUD_KEY_VIEW, { ...noopHandlers(), onSave });
    const key = inputOf(root, "cloud-key-input");
    if (key === null) throw new Error("key input missing");
    key.value = "sk-test-VALUE";
    root.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    await flushRedraw();
    expect(key.value).toBe("");
  });

  it("keeps the typed key when the save is refused", async () => {
    const onSave = vi.fn((_draft: CloudKeyDraft) => Promise.resolve(false));
    const root = render(EMPTY_CLOUD_KEY_VIEW, { ...noopHandlers(), onSave });
    const key = inputOf(root, "cloud-key-input");
    if (key === null) throw new Error("key input missing");
    key.value = "sk-test-VALUE";
    root.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    await flushRedraw();
    expect(key.value).toBe("sk-test-VALUE");
  });

  it("clears the typed key when Remove key is clicked", async () => {
    const onClear = vi.fn(() => Promise.resolve());
    const root = render(EMPTY_CLOUD_KEY_VIEW, { ...noopHandlers(), onClear });
    const key = inputOf(root, "cloud-key-input");
    if (key === null) throw new Error("key input missing");
    key.value = "sk-test-VALUE";
    root.querySelector<HTMLButtonElement>("button.cloud-key-clear")?.click();
    await flushRedraw();
    expect(onClear).toHaveBeenCalledOnce();
    expect(key.value).toBe("");
  });
});
