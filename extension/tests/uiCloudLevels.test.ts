import { describe, expect, it, vi, type Mock } from "vitest";
import { KIND_DEFAULTS } from "../src/cloudSetups";
import type { LevelTestResult } from "../src/cloudLevelTest";
import type { CloudLevel } from "../src/cloudSetups";
import {
  renderCloudSetupsPage,
  type CloudSetupsHandlers,
  type CloudSetupsView,
} from "../src/ui/panel/CloudSetupsPage";
import type {
  LevelListDraft,
  LevelListRow,
  LevelListSetup,
} from "../src/ui/panel/CloudLevelLists";
import { TEXT_CLOUD_LEVELS } from "../src/ui/cloudLevelStrings";
import { PROVIDER_REASON_COPY, TEXT_CLOUD_KEY } from "../src/ui/strings";

const CLAUDE: LevelListSetup = {
  id: "s-claude",
  name: "Claude home",
  kind: "anthropic",
};
const TEAM: LevelListSetup = {
  id: "s-openai",
  name: "Team OpenAI",
  kind: "openai",
};

const CLAUDE_ROW: LevelListRow = {
  setupId: "s-claude",
  model: "claude-haiku-5-5",
};
const TEAM_ROW: LevelListRow = { setupId: "s-openai", model: "gpt-4o-mini" };
const EMPTY_TEAM_ROW: LevelListRow = { setupId: "s-openai", model: "" };
const EMPTY_CLAUDE_ROW: LevelListRow = { setupId: "s-claude", model: "" };

/** One list per level; the rows are the given ones for quick and none for strong. */
function lists(
  quick: readonly LevelListRow[],
  strong: readonly LevelListRow[] = [],
): LevelListDraft[] {
  return [
    { level: "quick", rows: quick },
    { level: "strong", rows: strong },
  ];
}

/** The page handlers, with the two spies of the level lists. */
function handlers(): { page: CloudSetupsHandlers; onSave: Mock; onTest: Mock } {
  const onSave = vi.fn();
  const onTest = vi.fn();
  const page: CloudSetupsHandlers = {
    onSave: () => Promise.resolve(false),
    onDelete: () => Promise.resolve(),
    onEngineOrder: () => {},
    onBack: () => {},
    levelLists: { onSave, onTest },
  };
  return { page, onSave, onTest };
}

/** A page view with the given setups, lists and test results; the setup page parts stay empty. */
function viewWith(
  setups: readonly LevelListSetup[],
  levelLists: LevelListDraft[],
  testResults: readonly LevelTestResult[] = [],
  testing = false,
): CloudSetupsView {
  return {
    setups: [],
    answeredBy: [],
    usage: [],
    notice: null,
    engineOrder: "auto",
    engineStatus: TEXT_CLOUD_KEY.engineStatusNone,
    levelLists: { setups, lists: levelLists, testResults, testing },
  };
}

/** Waits for Preact to apply the state changes of the last event: its redraw is queued, not synchronous. */
function flushRedraw(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** The section of one level; the test fails when the page does not draw it. */
function levelSection(root: HTMLElement, level: CloudLevel): HTMLElement {
  const section = root.querySelector<HTMLElement>(
    `section.cloud-level[data-level="${level}"]`,
  );
  if (section === null) throw new Error(`no section for level ${level}`);
  return section;
}

/** The first element of a class inside a root; the test fails when it is absent. */
function find<TElement extends HTMLElement>(
  root: HTMLElement,
  selector: string,
): TElement {
  const element = root.querySelector<TElement>(selector);
  if (element === null) throw new Error(`no element ${selector}`);
  return element;
}

async function click(root: HTMLElement, selector: string): Promise<void> {
  find<HTMLButtonElement>(root, selector).click();
  await flushRedraw();
}

async function choose(
  root: HTMLElement,
  selector: string,
  value: string,
): Promise<void> {
  const select = find<HTMLSelectElement>(root, selector);
  select.value = value;
  select.dispatchEvent(new Event("change"));
  await flushRedraw();
}

describe("cloud level lists", () => {
  it("draws one section per level with its covers line", () => {
    const root = renderCloudSetupsPage(
      viewWith([CLAUDE], lists([CLAUDE_ROW])),
      handlers().page,
    );

    expect(root.querySelectorAll("section.cloud-level")).toHaveLength(2);
    expect(levelSection(root, "quick").textContent).toContain(
      TEXT_CLOUD_LEVELS.coversQuick,
    );
    expect(levelSection(root, "strong").textContent).toContain(
      TEXT_CLOUD_LEVELS.coversStrong,
    );
  });

  it("labels the second row as the fallback and hides Add fallback at two rows", () => {
    const root = renderCloudSetupsPage(
      viewWith([CLAUDE, TEAM], lists([CLAUDE_ROW, TEAM_ROW])),
      handlers().page,
    );
    const quick = levelSection(root, "quick");

    expect(quick.querySelectorAll(".cloud-level-row")).toHaveLength(2);
    expect(quick.querySelector(".cloud-level-add")).toBeNull();
    expect(
      quick.querySelectorAll(".cloud-level-row")[1]?.textContent,
    ).toContain(TEXT_CLOUD_LEVELS.fallback);
  });

  it("adds a fallback row to a one-row list", async () => {
    const root = renderCloudSetupsPage(
      viewWith([CLAUDE, TEAM], lists([CLAUDE_ROW])),
      handlers().page,
    );

    await click(levelSection(root, "quick"), ".cloud-level-add");

    expect(
      levelSection(root, "quick").querySelectorAll(".cloud-level-row"),
    ).toHaveLength(2);
  });

  it("sends the rows in shown order after Move up", async () => {
    const h = handlers();
    const root = renderCloudSetupsPage(
      viewWith([CLAUDE, TEAM], lists([CLAUDE_ROW, TEAM_ROW])),
      h.page,
    );
    const quick = levelSection(root, "quick");

    await click(quick, ".cloud-level-up");
    await click(quick, ".cloud-level-save");

    expect(h.onSave).toHaveBeenCalledWith("quick", [TEAM_ROW, CLAUDE_ROW]);
  });

  it("drops the row Remove names", async () => {
    const h = handlers();
    const root = renderCloudSetupsPage(
      viewWith([CLAUDE, TEAM], lists([CLAUDE_ROW, TEAM_ROW])),
      h.page,
    );
    const quick = levelSection(root, "quick");

    await click(quick, ".cloud-level-remove");
    await click(quick, ".cloud-level-save");

    expect(h.onSave).toHaveBeenCalledWith("quick", [TEAM_ROW]);
  });

  it("fills an empty model when an Anthropic setup is chosen", async () => {
    const root = renderCloudSetupsPage(
      viewWith([CLAUDE, TEAM], lists([EMPTY_TEAM_ROW])),
      handlers().page,
    );

    await choose(levelSection(root, "quick"), ".cloud-level-setup", CLAUDE.id);

    expect(
      find<HTMLInputElement>(levelSection(root, "quick"), ".cloud-level-model")
        .value,
    ).toBe(KIND_DEFAULTS.anthropic.model);
  });

  it("leaves the model empty when an OpenAI-compatible setup is chosen", async () => {
    const root = renderCloudSetupsPage(
      viewWith([CLAUDE, TEAM], lists([EMPTY_CLAUDE_ROW])),
      handlers().page,
    );

    await choose(levelSection(root, "quick"), ".cloud-level-setup", TEAM.id);

    expect(
      find<HTMLInputElement>(levelSection(root, "quick"), ".cloud-level-model")
        .value,
    ).toBe("");
  });

  it("disables Test while both lists are empty", () => {
    const root = renderCloudSetupsPage(
      viewWith([CLAUDE], lists([], [])),
      handlers().page,
    );

    expect(find<HTMLButtonElement>(root, ".cloud-levels-test").disabled).toBe(
      true,
    );
  });

  it("disables Test while a test runs", () => {
    const root = renderCloudSetupsPage(
      viewWith([CLAUDE], lists([CLAUDE_ROW]), [], true),
      handlers().page,
    );

    expect(find<HTMLButtonElement>(root, ".cloud-levels-test").disabled).toBe(
      true,
    );
  });

  it("sends the lists as shown to Test", async () => {
    const h = handlers();
    const root = renderCloudSetupsPage(
      viewWith([CLAUDE, TEAM], lists([CLAUDE_ROW, TEAM_ROW])),
      h.page,
    );

    await click(root, ".cloud-levels-test");

    expect(h.onTest).toHaveBeenCalledWith(lists([CLAUDE_ROW, TEAM_ROW]));
  });

  it("names the setup and model of a working result", () => {
    const result: LevelTestResult = {
      level: "quick",
      setupName: "Claude home",
      model: "claude-haiku-5-5",
      outcome: "ok",
      warnings: [],
    };
    const root = renderCloudSetupsPage(
      viewWith([CLAUDE], lists([CLAUDE_ROW]), [result]),
      handlers().page,
    );
    const line = find<HTMLLIElement>(root, ".cloud-test-result");

    expect(line.textContent).toContain("Claude home");
    expect(line.textContent).toContain("claude-haiku-5-5");
    expect(line.textContent).toContain(TEXT_CLOUD_LEVELS.testWorks);
  });

  it("gives the provider reason and both warnings of a failed result", () => {
    const result: LevelTestResult = {
      level: "strong",
      setupName: "Team OpenAI",
      model: "gpt-4o-mini",
      outcome: "no_credit",
      warnings: ["format", "no_images"],
    };
    const root = renderCloudSetupsPage(
      viewWith([TEAM], lists([], [TEAM_ROW]), [result]),
      handlers().page,
    );
    const line = find<HTMLLIElement>(root, ".cloud-test-result");

    expect(line.textContent).toContain(PROVIDER_REASON_COPY.no_credit.happened);
    expect(line.textContent).toContain(TEXT_CLOUD_LEVELS.formatWarning);
    expect(line.textContent).toContain(TEXT_CLOUD_LEVELS.noImagesWarning);
  });

  it("shows a hint in each level when there is no setup", () => {
    const root = renderCloudSetupsPage(
      viewWith([], lists([], [])),
      handlers().page,
    );

    expect(root.querySelectorAll(".cloud-level-hint")).toHaveLength(2);
    expect(root.querySelector(".cloud-level-row")).toBeNull();
  });

  it("takes the stored lists that arrive after the first draw", async () => {
    const page = handlers().page;
    const root = renderCloudSetupsPage(viewWith([], []), page);

    renderCloudSetupsPage(viewWith([CLAUDE], lists([])), page, root);
    await click(levelSection(root, "strong"), ".cloud-level-add");

    expect(levelSection(root, "strong").querySelectorAll(".cloud-level-row")).toHaveLength(1);
  });

  it("keeps the unsaved rows of one level when the other level's stored rows change", async () => {
    const page = handlers().page;
    const root = renderCloudSetupsPage(viewWith([CLAUDE], lists([])), page);
    await click(levelSection(root, "strong"), ".cloud-level-add");

    renderCloudSetupsPage(viewWith([CLAUDE], lists([CLAUDE_ROW])), page, root);
    await flushRedraw();

    expect(levelSection(root, "quick").querySelectorAll(".cloud-level-row")).toHaveLength(1);
    expect(levelSection(root, "strong").querySelectorAll(".cloud-level-row")).toHaveLength(1);
  });
});
