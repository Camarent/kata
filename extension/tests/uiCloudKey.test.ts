import { describe, expect, it, vi } from "vitest";
import type { AddonModelUsage } from "../src/coreClientUsage";
import { renderCloudKeySettings, type CloudKeyHandlers, type CloudKeyView } from "../src/ui/panel/CloudKeyForm";
import { TEXT_CLOUD_KEY } from "../src/ui/strings";

/** Handlers that record nothing: the render tests only read the DOM. */
function noopHandlers(): CloudKeyHandlers {
  return {
    onOpen: () => Promise.resolve(),
    onSave: () => Promise.resolve(),
    onTest: () => Promise.resolve(),
    onClear: () => Promise.resolve(),
    onBack: () => {},
  };
}

const ONE_USAGE: AddonModelUsage[] = [
  { model: "claude-x", input_tokens: 12, output_tokens: 7, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, calls: 2 },
];

/** Renders the page for a view and returns its root element. */
function render(view: CloudKeyView | undefined): HTMLElement {
  return renderCloudKeySettings(view, noopHandlers());
}

describe("renderCloudKeySettings", () => {
  it("shows the masked key and never the raw key text", () => {
    const root = render({ masked: "sk-ant-...1234", usage: [], notice: null });
    expect(root.textContent).toContain("sk-ant-...1234");
    expect(root.textContent).not.toContain("SECRETKEY");
  });

  it("shows no stored key line when no key is saved", () => {
    const root = render({ masked: null, usage: [], notice: null });
    expect(root.textContent).toContain(TEXT_CLOUD_KEY.none);
  });

  it("labels the password field and states where the key is stored", () => {
    const root = render(undefined);
    const input = root.querySelector<HTMLInputElement>("input.cloud-key-input");
    expect(input?.type).toBe("password");
    expect(input?.getAttribute("aria-label")).toBe(TEXT_CLOUD_KEY.label);
    expect(root.textContent).toContain(TEXT_CLOUD_KEY.storage);
  });

  it("shows one usage line per add-on model", () => {
    const root = render({ masked: null, usage: ONE_USAGE, notice: null });
    const rows = root.querySelectorAll("li.cloud-key-usage-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toBe("claude-x: 12 input, 7 output tokens");
  });

  it("shows no usage section for an empty list", () => {
    const root = render({ masked: null, usage: [], notice: null });
    expect(root.querySelector("section.cloud-key-usage")).toBeNull();
  });

  it("calls onBack from the back button", () => {
    const onBack = vi.fn();
    const root = renderCloudKeySettings(undefined, { ...noopHandlers(), onBack });
    root.querySelector<HTMLButtonElement>("button.cloud-key-back")?.click();
    expect(onBack).toHaveBeenCalledOnce();
  });
});
