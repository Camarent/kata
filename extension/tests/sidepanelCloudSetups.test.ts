// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { saveAnsweredBy, type LevelAnswer } from "../src/answeredBy";
import { KIND_DEFAULTS } from "../src/cloudSetups";
import { loadCloudSetups, saveLevel, saveSetup, type CloudSetup } from "../src/cloudSetups";
import { loadEngineOrder } from "../src/engineOrder";
import type { PanelState } from "../src/sidepanelState";
import { cloudSetupsHandlers } from "../src/sidepanelCloudSetups";
import type { StorageArea } from "../src/tokenStore";
import type { AddonModelUsage } from "../src/coreClientUsage";
import type { CloudSetupDraft } from "../src/ui/panel/CloudSetupsPage";
import { TEXT_CLOUD_KEY } from "../src/ui/strings";
import { userMessage } from "../src/ui/userMessage";

/** Storage fake: holds what is written, nothing leaves the test. */
function memoryArea(): StorageArea {
  const data: Record<string, unknown> = {};
  return {
    get: (key) => Promise.resolve({ [key]: data[key] }),
    set: (items) => {
      Object.assign(data, items);
      return Promise.resolve();
    },
    remove: (key) => {
      delete data[key];
      return Promise.resolve();
    },
  };
}

/** Permission API fake: grants or refuses every request, and records the requests. */
function permissionsApi(granted: boolean) {
  const request = vi.fn((_request: { origins: string[] }) => Promise.resolve(granted));
  const contains = vi.fn((_request: { origins: string[] }) => Promise.resolve(granted));
  return { request, contains };
}

/** Fetch fake that answers every call with the given status. */
function answeringStatus(status: number): typeof fetch {
  return (() => Promise.resolve(new Response("{}", { status }))) as typeof fetch;
}

const RAW_KEY = "sk-team-SECRETKEY9f2a";
const MASKED_KEY = "sk-team...9f2a";
const TEAM: CloudSetup = {
  id: "s-team",
  name: "Team OpenAI",
  kind: "openai",
  baseUrl: "https://gw.example.test/v1",
  apiKey: RAW_KEY,
};
const OTHER: CloudSetup = {
  id: "s-other",
  name: "Claude home",
  kind: "anthropic",
  baseUrl: KIND_DEFAULTS.anthropic.baseUrl,
  apiKey: "sk-ant-api03-OTHERKEY",
};
const ONE_USAGE: AddonModelUsage[] = [
  {
    model: "claude-x",
    input_tokens: 10,
    output_tokens: 5,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    calls: 1,
  },
];
const ANSWERED: LevelAnswer = {
  kind: "answered",
  setupName: "Team OpenAI",
  model: "gpt-x",
  at: 1,
  because: null,
};

/** A panel state with no cloud setups view yet, as the boot script leaves it. */
function panelState(): PanelState {
  return { session: null, status: { kind: "idle" } };
}

/** A save draft for the team setup, with overrides. */
function draftOf(overrides: Partial<CloudSetupDraft> = {}): CloudSetupDraft {
  return {
    id: null,
    name: "New model",
    kind: "openai",
    baseUrl: "https://new.example.test/v1",
    apiKey: "sk-new-KEY",
    ...overrides,
  };
}

/** Builds the handlers over fresh fakes; the caller seeds storage first when a case needs it. */
function setup(
  options: { granted?: boolean; usage?: () => Promise<AddonModelUsage[]>; fetchFn?: typeof fetch } = {},
) {
  const area = memoryArea();
  const state = panelState();
  const draw = vi.fn();
  const permissions = permissionsApi(options.granted ?? true);
  const handlers = cloudSetupsHandlers({
    area,
    fetchFn: options.fetchFn ?? answeringStatus(200),
    permissions,
    state,
    draw,
    loadUsage: options.usage ?? (() => Promise.resolve(ONE_USAGE)),
    newId: () => "s-new",
  });
  return { area, state, draw, permissions, handlers };
}

describe("cloud models page handlers", () => {
  it("open_loads_setups_lists_order_status_answers_and_usage_into_view", async () => {
    const { area, state, handlers } = setup();
    await saveSetup(area, TEAM);
    await saveSetup(area, OTHER);
    await saveLevel(area, "quick", [{ setupId: TEAM.id, model: "gpt-x" }]);
    await saveLevel(area, "strong", [{ setupId: OTHER.id, model: "claude-y" }]);
    await saveAnsweredBy(area, "quick", ANSWERED);
    await saveAnsweredBy(area, "strong", ANSWERED);

    await handlers.onOpen();

    const view = state.cloudSetups;
    expect(view?.setups.map((row) => row.name)).toEqual(["Team OpenAI", "Claude home"]);
    expect(view?.levelLists.lists).toEqual([
      { level: "quick", rows: [{ setupId: TEAM.id, model: "gpt-x" }] },
      { level: "strong", rows: [{ setupId: OTHER.id, model: "claude-y" }] },
    ]);
    expect(view?.engineOrder).toBe("auto");
    expect(view?.engineStatus).toBe(TEXT_CLOUD_KEY.engineStatusNone);
    expect(view?.answeredBy).toHaveLength(2);
    expect(view?.usage).toEqual(ONE_USAGE);
    expect(view?.notice).toBeNull();
  });

  it("open_holds_the_masked_key_only", async () => {
    const { area, state, handlers } = setup();
    await saveSetup(area, TEAM);

    await handlers.onOpen();

    expect(state.cloudSetups?.setups[0]?.maskedKey).toBe(MASKED_KEY);
    expect(JSON.stringify(state.cloudSetups)).not.toContain(RAW_KEY);
  });

  it("open_with_failed_usage_read_still_opens_with_a_notice", async () => {
    const failure = new Error("usage store is down");
    const { area, state, handlers } = setup({
      usage: () => Promise.reject(failure),
    });
    await saveSetup(area, TEAM);

    await handlers.onOpen();

    expect(state.cloudSetups?.setups).toHaveLength(1);
    expect(state.cloudSetups?.notice).toBe(userMessage(failure));
    expect(state.cloudSetups?.usage).toEqual([]);
  });

  it("save_asks_for_the_setup_origin_before_any_await", async () => {
    const { area, permissions, handlers } = setup();

    const pending = handlers.onSave(draftOf());
    // The request is made in the same call, before the handler awaits anything.
    expect(permissions.request).toHaveBeenCalledTimes(1);
    expect(permissions.request).toHaveBeenCalledWith({ origins: ["https://new.example.test/*"] });
    expect(await pending).toBe(true);
    expect((await loadCloudSetups(area)).setups.map((item) => item.name)).toEqual(["New model"]);
  });

  it("save_refused_permission_stores_nothing_and_names_the_setup", async () => {
    const { area, state, handlers } = setup({ granted: false });

    const saved = await handlers.onSave(draftOf());

    expect(saved).toBe(false);
    expect((await loadCloudSetups(area)).setups).toEqual([]);
    expect(state.cloudSetups?.notice).toBe(
      "The browser did not grant access to New model. Nothing was saved.",
    );
  });

  it("save_refused_by_the_store_shows_its_message_and_stores_nothing", async () => {
    const { area, state, handlers } = setup();

    // An Anthropic setup with an empty key is refused by the store's check, after the permission step.
    const saved = await handlers.onSave(draftOf({ kind: "anthropic", baseUrl: KIND_DEFAULTS.anthropic.baseUrl, apiKey: "" }));

    expect(saved).toBe(false);
    expect((await loadCloudSetups(area)).setups).toEqual([]);
    expect(state.cloudSetups?.notice).toEqual(expect.any(String));
    expect(state.cloudSetups?.notice).not.toBe("");
  });

  it("save_keeps_the_raw_key_out_of_the_view", async () => {
    const { area, state, handlers } = setup();

    await handlers.onSave(draftOf({ apiKey: RAW_KEY }));

    expect((await loadCloudSetups(area)).setups[0]?.apiKey).toBe(RAW_KEY);
    expect(JSON.stringify(state.cloudSetups)).not.toContain(RAW_KEY);
  });

  it("delete_notice_names_each_level_that_lost_an_entry", async () => {
    const { area, state, handlers } = setup();
    await saveSetup(area, TEAM);
    await saveLevel(area, "quick", [{ setupId: TEAM.id, model: "gpt-x" }]);
    await saveLevel(area, "strong", [{ setupId: TEAM.id, model: "gpt-y" }]);

    await handlers.onDelete(TEAM.id);

    expect((await loadCloudSetups(area)).setups).toEqual([]);
    expect(state.cloudSetups?.notice).toBe("Model removed. Removed from: Quick, Strong.");
  });

  it("level_save_stores_rows_in_the_sent_order", async () => {
    const { area, state, handlers } = setup();
    await saveSetup(area, TEAM);
    await saveSetup(area, OTHER);
    await handlers.onOpen();

    handlers.levelLists.onSave("quick", [
      { setupId: OTHER.id, model: "claude-y" },
      { setupId: TEAM.id, model: "gpt-x" },
    ]);

    await vi.waitFor(() => {
      expect(state.cloudSetups?.levelLists.lists[0]?.rows).toEqual([
        { setupId: OTHER.id, model: "claude-y" },
        { setupId: TEAM.id, model: "gpt-x" },
      ]);
    });
    expect((await loadCloudSetups(area)).levels.quick.map((entry) => entry.setupId)).toEqual([
      OTHER.id,
      TEAM.id,
    ]);
  });

  it("engine_order_change_is_stored", async () => {
    const { area, handlers } = setup();

    handlers.onEngineOrder("cloud");

    await vi.waitFor(async () => {
      expect(await loadEngineOrder(area)).toBe("cloud");
    });
  });

  it("test_asks_for_the_listed_origins_once_then_shows_results", async () => {
    const { area, state, permissions, handlers } = setup();
    await saveSetup(area, TEAM);
    await saveLevel(area, "quick", [{ setupId: TEAM.id, model: "gpt-x" }]);
    await handlers.onOpen();
    const lists = state.cloudSetups?.levelLists.lists ?? [];

    handlers.levelLists.onTest(lists);

    // The origin request is made in the same call, and a second click starts nothing.
    expect(permissions.request).toHaveBeenCalledTimes(1);
    expect(permissions.request).toHaveBeenCalledWith({ origins: ["https://gw.example.test/*"] });
    handlers.levelLists.onTest(lists);
    expect(permissions.request).toHaveBeenCalledTimes(1);

    await vi.waitFor(() => {
      expect(state.cloudSetups?.levelLists.testing).toBe(false);
    });
    expect(state.cloudSetups?.levelLists.testResults).toHaveLength(1);
  });

  it("test_of_a_loopback_setup_asks_for_no_permission", async () => {
    const { area, state, permissions, handlers } = setup();
    await saveSetup(area, { ...TEAM, baseUrl: "http://127.0.0.1:8080/v1" });
    await saveLevel(area, "quick", [{ setupId: TEAM.id, model: "gpt-x" }]);
    await handlers.onOpen();

    handlers.levelLists.onTest(state.cloudSetups?.levelLists.lists ?? []);

    await vi.waitFor(() => {
      expect(state.cloudSetups?.levelLists.testResults).toHaveLength(1);
    });
    expect(permissions.request).not.toHaveBeenCalled();
  });

  it("test_runs_the_model_shown_in_an_edited_unsaved_row", async () => {
    const requested: string[] = [];
    const fetchFn: typeof fetch = async (_input, init) => {
      requested.push(String(init?.body));
      return new Response("{}", { status: 200 });
    };
    const { area, state, handlers } = setup({ fetchFn });
    await saveSetup(area, TEAM);
    await saveLevel(area, "quick", [{ setupId: TEAM.id, model: "gpt-x" }]);
    await handlers.onOpen();
    // The row is edited on screen and not saved.
    const shown = (state.cloudSetups?.levelLists.lists ?? []).map((draft) =>
      draft.level === "quick" ? { level: draft.level, rows: [{ setupId: TEAM.id, model: "gpt-z" }] } : draft,
    );

    handlers.levelLists.onTest(shown);

    await vi.waitFor(() => {
      expect(state.cloudSetups?.levelLists.testing).toBe(false);
    });
    expect(requested.join("\n")).toContain("gpt-z");
    expect(requested.join("\n")).not.toContain("gpt-x");
  });

  it("test_of_a_removed_unsaved_row_does_not_request_its_origin", async () => {
    const { area, state, permissions, handlers } = setup();
    await saveSetup(area, TEAM);
    await saveLevel(area, "quick", [{ setupId: TEAM.id, model: "gpt-x" }]);
    await handlers.onOpen();
    // The row is removed on screen and not saved: its setup's origin is not asked for, so nothing is reported missing.
    handlers.levelLists.onTest([
      { level: "quick", rows: [] },
      { level: "strong", rows: [] },
    ]);

    await vi.waitFor(() => {
      expect(state.cloudSetups?.levelLists.testing).toBe(false);
    });
    expect(permissions.request).not.toHaveBeenCalled();
    expect(state.cloudSetups?.levelLists.testResults).toEqual([]);
  });

  it("back_navigates_to_settings_home_once", () => {
    const { state, draw, handlers } = setup();
    state.settingsPage = "cloudKey";

    handlers.onBack();

    expect(state.settingsPage).toBeNull();
    expect(draw).toHaveBeenCalledTimes(1);
  });
});
