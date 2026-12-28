import { describe, expect, it, vi } from "vitest";
import { KIND_DEFAULTS } from "../src/cloudSetups";
import type { AddonModelUsage } from "../src/coreClientUsage";
import {
  renderCloudSetupsPage,
  type CloudSetupDraft,
  type CloudSetupRow,
  type CloudSetupsHandlers,
  type CloudSetupsView,
} from "../src/ui/panel/CloudSetupsPage";
import { TEXT_CLOUD_SETUPS } from "../src/ui/cloudSetupStrings";
import { TEXT_CLOUD_KEY } from "../src/ui/strings";

const OPENAI_SETUP: CloudSetupRow = {
  id: "s-openai",
  name: "Team OpenAI",
  kind: "openai",
  baseUrl: "https://gw.example.test/v1",
  maskedKey: "sk-...9f2a",
  levels: ["quick", "strong"],
};

const ANTHROPIC_SETUP: CloudSetupRow = {
  id: "s-claude",
  name: "Claude home",
  kind: "anthropic",
  baseUrl: KIND_DEFAULTS.anthropic.baseUrl,
  maskedKey: null,
  levels: [],
};

const EMPTY_VIEW: CloudSetupsView = {
  setups: [],
  answeredBy: [],
  usage: [],
  notice: null,
  engineOrder: "auto",
  engineStatus: TEXT_CLOUD_KEY.engineStatusNone,
  levelLists: { setups: [], lists: [], testResults: [], testing: false },
};

/** Handlers that record nothing unless a test replaces one. */
function noopHandlers(): CloudSetupsHandlers {
  return {
    onSave: () => Promise.resolve(false),
    onDelete: () => Promise.resolve(),
    onEngineOrder: () => {},
    onBack: () => {},
    levelLists: { onSave: () => {}, onTest: () => {} },
  };
}

/** Waits for Preact to apply the state changes of the last event: its redraw is queued, not synchronous. */
function flushRedraw(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Renders the page for a view and returns its root element. */
function render(
  view: CloudSetupsView,
  handlers: CloudSetupsHandlers = noopHandlers(),
): HTMLElement {
  return renderCloudSetupsPage(view, handlers);
}

/** Clicks a button and waits for the redraw the click causes. */
async function clickButton(
  root: HTMLElement,
  className: string,
): Promise<void> {
  const button = root.querySelector<HTMLButtonElement>(`button.${className}`);
  if (button === null) throw new Error(`button.${className} missing`);
  button.click();
  await flushRedraw();
}

/** Types into an input and fires the input event the browser fires. */
async function typeInto(
  root: HTMLElement,
  className: string,
  value: string,
): Promise<void> {
  const input = root.querySelector<HTMLInputElement>(`input.${className}`);
  if (input === null) throw new Error(`input.${className} missing`);
  input.value = value;
  input.dispatchEvent(new Event("input"));
  await flushRedraw();
}

/** Selects a value in a select and fires the change event the browser fires. */
async function choose(
  root: HTMLElement,
  className: string,
  value: string,
): Promise<void> {
  const select = root.querySelector<HTMLSelectElement>(`select.${className}`);
  if (select === null) throw new Error(`select.${className} missing`);
  select.value = value;
  select.dispatchEvent(new Event("change"));
  await flushRedraw();
}

/** Submits the setup form and waits for the save to settle and the page to redraw. */
async function submitForm(root: HTMLElement): Promise<void> {
  const form = root.querySelector<HTMLFormElement>("form.cloud-setup-form");
  if (form === null) throw new Error("form.cloud-setup-form missing");
  form.dispatchEvent(new Event("submit", { cancelable: true }));
  await flushRedraw();
}

function inputValue(root: HTMLElement, className: string): string | undefined {
  return root.querySelector<HTMLInputElement>(`input.${className}`)?.value;
}

describe("renderCloudSetupsPage: the setup list", () => {
  it("shows the section with the title Cloud models", () => {
    const root = render(EMPTY_VIEW);
    expect(root.querySelector("section.cloud-setups h3")?.textContent).toBe(
      "Cloud models",
    );
  });

  it("shows one row per setup with its name, type, address and masked key", () => {
    const root = render({ ...EMPTY_VIEW, setups: [OPENAI_SETUP] });
    const row = root.querySelector("li.cloud-setup-row");
    expect(row?.textContent).toContain("Team OpenAI");
    expect(row?.textContent).toContain("OpenAI-compatible");
    expect(row?.textContent).toContain("https://gw.example.test/v1");
    expect(row?.textContent).toContain("sk-...9f2a");
    expect(row?.querySelector("button.cloud-setup-edit")).not.toBeNull();
    expect(row?.querySelector("button.cloud-setup-delete")).not.toBeNull();
  });

  it("shows the no-key line for a setup without a stored key", () => {
    const root = render({ ...EMPTY_VIEW, setups: [ANTHROPIC_SETUP] });
    expect(root.querySelector("li.cloud-setup-row")?.textContent).toContain(
      TEXT_CLOUD_SETUPS.rowNoKey,
    );
  });

  it("shows the empty line and no row when no setup is stored", () => {
    const root = render(EMPTY_VIEW);
    expect(root.querySelector(".cloud-setups-empty")?.textContent).toBe(
      TEXT_CLOUD_SETUPS.empty,
    );
    expect(root.querySelectorAll("li.cloud-setup-row")).toHaveLength(0);
  });
});

describe("renderCloudSetupsPage: the setup form", () => {
  it("opens the form with its four fields when Add is pressed", async () => {
    const root = render(EMPTY_VIEW);
    expect(root.querySelector("form.cloud-setup-form")).toBeNull();
    await clickButton(root, "cloud-setup-add");
    expect(root.querySelector("form.cloud-setup-form")).not.toBeNull();
    for (const field of [
      "cloud-setup-name",
      "cloud-setup-base-url",
      "cloud-setup-key",
    ]) {
      expect(root.querySelector(`input.${field}`)).not.toBeNull();
    }
    expect(root.querySelector("select.cloud-setup-kind")).not.toBeNull();
  });

  it("fills the default address of the chosen type", async () => {
    const root = render(EMPTY_VIEW);
    await clickButton(root, "cloud-setup-add");
    await choose(root, "cloud-setup-kind", "openai");
    expect(inputValue(root, "cloud-setup-base-url")).toBe(
      KIND_DEFAULTS.openai.baseUrl,
    );
    await choose(root, "cloud-setup-kind", "anthropic");
    expect(inputValue(root, "cloud-setup-base-url")).toBe(
      KIND_DEFAULTS.anthropic.baseUrl,
    );
  });

  it("opens the edit form filled from the setup with an empty key field and the keep text", async () => {
    const root = render({ ...EMPTY_VIEW, setups: [OPENAI_SETUP] });
    await clickButton(root, "cloud-setup-edit");
    expect(inputValue(root, "cloud-setup-name")).toBe("Team OpenAI");
    expect(inputValue(root, "cloud-setup-base-url")).toBe(
      "https://gw.example.test/v1",
    );
    expect(inputValue(root, "cloud-setup-key")).toBe("");
    expect(root.querySelector(".cloud-setup-key-keep")?.textContent).toBe(
      TEXT_CLOUD_SETUPS.keyKeep,
    );
  });

  it("offers both provider kinds and selects the saved one in the edit form", async () => {
    const root = render({ ...EMPTY_VIEW, setups: [OPENAI_SETUP] });
    await clickButton(root, "cloud-setup-edit");
    const select = root.querySelector<HTMLSelectElement>(
      "select.cloud-setup-kind",
    );
    expect(select?.value).toBe("openai");
    expect(
      [...(select?.querySelectorAll<HTMLOptionElement>("option") ?? [])].map(
        (option) => option.textContent,
      ),
    ).toEqual([TEXT_CLOUD_KEY.kindAnthropic, TEXT_CLOUD_KEY.kindOpenai]);
  });

  it("sends name, type, address and the typed key once on Save", async () => {
    const onSave = vi.fn((_draft: CloudSetupDraft) => Promise.resolve(true));
    const root = render(EMPTY_VIEW, { ...noopHandlers(), onSave });
    await clickButton(root, "cloud-setup-add");
    await typeInto(root, "cloud-setup-name", "Mine");
    await choose(root, "cloud-setup-kind", "openai");
    await typeInto(root, "cloud-setup-key", "SECRETKEY-1");
    await submitForm(root);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({
      id: null,
      name: "Mine",
      kind: "openai",
      baseUrl: KIND_DEFAULTS.openai.baseUrl,
      apiKey: "SECRETKEY-1",
    });
  });

  it("empties the key field after a saved setup", async () => {
    const root = render(EMPTY_VIEW, {
      ...noopHandlers(),
      onSave: () => Promise.resolve(true),
    });
    await clickButton(root, "cloud-setup-add");
    await typeInto(root, "cloud-setup-key", "SECRETKEY-2");
    await submitForm(root);
    expect(inputValue(root, "cloud-setup-key")).toBe("");
  });

  it("keeps the key field after a refused setup", async () => {
    const root = render(EMPTY_VIEW, {
      ...noopHandlers(),
      onSave: () => Promise.resolve(false),
    });
    await clickButton(root, "cloud-setup-add");
    await typeInto(root, "cloud-setup-key", "SECRETKEY-3");
    await submitForm(root);
    expect(inputValue(root, "cloud-setup-key")).toBe("SECRETKEY-3");
  });

  it("gives a blank add form after a saved new setup, so a second Save cannot repeat it", async () => {
    const onSave = vi.fn((_draft: CloudSetupDraft) => Promise.resolve(true));
    const root = render(EMPTY_VIEW, { ...noopHandlers(), onSave });
    await clickButton(root, "cloud-setup-add");
    await typeInto(root, "cloud-setup-name", "Work");
    await typeInto(root, "cloud-setup-key", "SECRETKEY-5");
    await submitForm(root);
    await submitForm(root);
    expect(onSave).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: null, name: "", apiKey: "" }),
    );
  });

  it("sends one Save while the first one is still running", async () => {
    const onSave = vi.fn(
      (_draft: CloudSetupDraft) => new Promise<boolean>(() => {}),
    );
    const root = render(EMPTY_VIEW, { ...noopHandlers(), onSave });
    await clickButton(root, "cloud-setup-add");
    await submitForm(root);
    await submitForm(root);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("sends one Save while a Save is pending, even after the form is reopened", async () => {
    const onSave = vi.fn(
      (_draft: CloudSetupDraft) => new Promise<boolean>(() => {}),
    );
    const root = render(
      { ...EMPTY_VIEW, setups: [OPENAI_SETUP] },
      { ...noopHandlers(), onSave },
    );
    await clickButton(root, "cloud-setup-add");
    await submitForm(root);
    await clickButton(root, "cloud-setup-cancel");
    await clickButton(root, "cloud-setup-edit");
    await submitForm(root);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("points the key field at the keep text only when the text is drawn", async () => {
    const root = render({ ...EMPTY_VIEW, setups: [OPENAI_SETUP] });
    await clickButton(root, "cloud-setup-add");
    expect(
      root
        .querySelector("input.cloud-setup-key")
        ?.hasAttribute("aria-describedby"),
    ).toBe(false);
    await clickButton(root, "cloud-setup-cancel");
    await clickButton(root, "cloud-setup-edit");
    expect(
      root
        .querySelector("input.cloud-setup-key")
        ?.getAttribute("aria-describedby"),
    ).toBe("cloud-setup-key-keep");
  });

  it("never shows the raw key in the drawn text while it is typed and after a save", async () => {
    const view: CloudSetupsView = { ...EMPTY_VIEW, setups: [OPENAI_SETUP] };
    const host = document.createElement("div");
    document.body.append(host);
    try {
      renderCloudSetupsPage(
        view,
        { ...noopHandlers(), onSave: () => Promise.resolve(true) },
        host,
      );
      await clickButton(host, "cloud-setup-edit");
      await typeInto(host, "cloud-setup-key", "SECRETKEY-4");
      renderCloudSetupsPage(
        view,
        { ...noopHandlers(), onSave: () => Promise.resolve(true) },
        host,
      );
      await flushRedraw();
      expect(host.textContent).not.toContain("SECRETKEY-4");
      await submitForm(host);
      expect(host.textContent).not.toContain("SECRETKEY-4");
    } finally {
      host.remove();
    }
  });

  it("labels every field of the form", async () => {
    const root = render(EMPTY_VIEW);
    await clickButton(root, "cloud-setup-add");
    for (const field of [
      "cloud-setup-name",
      "cloud-setup-kind",
      "cloud-setup-base-url",
      "cloud-setup-key",
    ]) {
      expect(root.querySelector(`.${field}`)?.closest("label")).not.toBeNull();
    }
  });
});

describe("renderCloudSetupsPage: delete", () => {
  it("asks in place and names the levels that use the setup before it removes it", async () => {
    const onDelete = vi.fn((_id: string) => Promise.resolve());
    const root = render(
      { ...EMPTY_VIEW, setups: [OPENAI_SETUP] },
      { ...noopHandlers(), onDelete },
    );
    await clickButton(root, "cloud-setup-delete");
    expect(onDelete).not.toHaveBeenCalled();
    const question =
      root.querySelector(".cloud-setup-delete-confirm")?.textContent ?? "";
    expect(question).toContain("Quick");
    expect(question).toContain("Strong");
    await clickButton(root, "cloud-setup-delete-ok");
    expect(onDelete).toHaveBeenCalledWith("s-openai");
  });

  it("says no level uses a setup that no level lists", async () => {
    const root = render({ ...EMPTY_VIEW, setups: [ANTHROPIC_SETUP] });
    await clickButton(root, "cloud-setup-delete");
    expect(
      root.querySelector(".cloud-setup-delete-confirm")?.textContent,
    ).toContain(TEXT_CLOUD_SETUPS.deleteUnused);
  });

  it("keeps the setup when the delete is cancelled", async () => {
    const onDelete = vi.fn((_id: string) => Promise.resolve());
    const root = render(
      { ...EMPTY_VIEW, setups: [OPENAI_SETUP] },
      { ...noopHandlers(), onDelete },
    );
    await clickButton(root, "cloud-setup-delete");
    await clickButton(root, "cloud-setup-delete-cancel");
    expect(root.querySelector(".cloud-setup-delete-confirm")).toBeNull();
    expect(onDelete).not.toHaveBeenCalled();
  });
});

describe("renderCloudSetupsPage: engine order, notices and usage", () => {
  it("offers automatic, local first and cloud first and sends a change", async () => {
    const onEngineOrder = vi.fn((_order: string) => {});
    const root = render(EMPTY_VIEW, { ...noopHandlers(), onEngineOrder });
    const options = [
      ...root.querySelectorAll<HTMLOptionElement>(
        "select.cloud-engine-order option",
      ),
    ];
    expect(options.map((option) => option.textContent)).toEqual([
      "Automatic",
      "Local first",
      "Cloud first",
    ]);
    await choose(root, "cloud-engine-order", "cloud");
    expect(onEngineOrder).toHaveBeenCalledWith("cloud");
  });

  it("selects the saved engine order", () => {
    const root = render({ ...EMPTY_VIEW, engineOrder: "local" });
    expect(
      root.querySelector<HTMLSelectElement>("select.cloud-engine-order")?.value,
    ).toBe("local");
  });

  it("shows the storage note, the notice with role status, the engine status and one line per answered level", () => {
    const root = render({
      ...EMPTY_VIEW,
      notice: "Model saved.",
      engineStatus: "Last answered by: cloud",
      answeredBy: [
        "Quick: answered by Claude home (claude-haiku-5-5).",
        "Strong: no answer.",
      ],
    });
    expect(root.querySelector(".cloud-setups-storage")?.textContent).toBe(
      TEXT_CLOUD_KEY.storage,
    );
    expect(
      root.querySelector(".cloud-setups-notice")?.getAttribute("role"),
    ).toBe("status");
    expect(root.querySelector(".cloud-setups-notice")?.textContent).toBe(
      "Model saved.",
    );
    expect(root.querySelector(".cloud-engine-status")?.textContent).toBe(
      "Last answered by: cloud",
    );
    expect(
      [...root.querySelectorAll("p.answered-by")].map(
        (line) => line.textContent,
      ),
    ).toEqual([
      "Quick: answered by Claude home (claude-haiku-5-5).",
      "Strong: no answer.",
    ]);
  });

  it("shows one usage row per model with its tokens", () => {
    const usage: AddonModelUsage[] = [
      {
        model: "claude-x",
        input_tokens: 12,
        output_tokens: 7,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
        calls: 2,
      },
    ];
    const root = render({ ...EMPTY_VIEW, usage });
    const rows = root.querySelectorAll(".cloud-usage-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toBe("claude-x: 12 input, 7 output tokens");
  });

  it("shows no usage section for an empty usage list", () => {
    const root = render({ ...EMPTY_VIEW, usage: [] });
    expect(root.querySelector("section.cloud-usage")).toBeNull();
  });
});

describe("renderCloudSetupsPage: back and redraw", () => {
  it("sends the back action from the Back control", async () => {
    const onBack = vi.fn(() => {});
    const root = render(EMPTY_VIEW, { ...noopHandlers(), onBack });
    await clickButton(root, "cloud-setup-back");
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("fills the level lists that storage loads after the first draw", async () => {
    const host = document.createElement("div");
    renderCloudSetupsPage(EMPTY_VIEW, noopHandlers(), host);
    const loaded: CloudSetupsView = {
      ...EMPTY_VIEW,
      levelLists: {
        ...EMPTY_VIEW.levelLists,
        setups: [{ id: "s-claude", name: "Claude home", kind: "anthropic" }],
        lists: [{ level: "quick", rows: [{ setupId: "s-claude", model: "claude-y" }] }],
      },
    };
    renderCloudSetupsPage(loaded, noopHandlers(), host);
    await flushRedraw();
    expect(host.querySelector<HTMLButtonElement>("button.cloud-levels-test")?.disabled).toBe(false);
  });

  it("keeps the typed text and the focus when the page is drawn again with the same view", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    try {
      renderCloudSetupsPage(EMPTY_VIEW, noopHandlers(), host);
      await clickButton(host, "cloud-setup-add");
      await typeInto(host, "cloud-setup-name", "Draft name");
      host.querySelector<HTMLInputElement>("input.cloud-setup-name")?.focus();
      renderCloudSetupsPage(EMPTY_VIEW, noopHandlers(), host);
      await flushRedraw();
      expect(inputValue(host, "cloud-setup-name")).toBe("Draft name");
      expect(document.activeElement).toBe(
        host.querySelector("input.cloud-setup-name"),
      );
    } finally {
      host.remove();
    }
  });
});
