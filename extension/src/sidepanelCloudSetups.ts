/**
 * Cloud models page of the Settings tab: open the page, save and delete setups, set the engine order,
 * save the Quick and Strong lists and test them. The handlers keep only masked keys in the panel state;
 * the raw key goes straight to storage. The page's markup is the Preact component in
 * ui/panel/CloudSetupsPage.tsx.
 */

import { loadAnsweredByLevels } from "./answeredBy";
import {
  CLOUD_LEVELS,
  deleteSetup,
  loadCloudSetups,
  maskKey,
  saveLevel,
  saveSetup,
  storeAsShown,
  type CloudLevel,
  type CloudSetup,
  type CloudSetups,
} from "./cloudSetups";
import { testLevels, type LevelTestResult } from "./cloudLevelTest";
import type { AddonModelUsage } from "./coreClientUsage";
import { loadEngineOrder, saveEngineOrder } from "./engineOrder";
import {
  loadEngineMissing,
  loadLastEngine,
  type EngineMissing,
  type LastEngine,
} from "./engineStatus";
import { defaultModelTable } from "./modelLevels";
import type { LocalModelSettings } from "./localModel";
import {
  LOOPBACK_ORIGIN_PATTERNS,
  originPattern,
  requestHostPermission,
  type HostPermissionsApi,
} from "./localModelPermission";
import type { PanelState } from "./sidepanelState";
import type { StorageArea } from "./tokenStore";
import { answeredByText } from "./ui/answeredByStrings";
import {
  LEVEL_NAMES,
  type CloudLevelListsView,
  type LevelListDraft,
} from "./ui/panel/CloudLevelLists";
import {
  type CloudSetupDraft,
  type CloudSetupRow,
  type CloudSetupsHandlers,
  type CloudSetupsView,
} from "./ui/panel/CloudSetupsPage";
import { failureMessage } from "./ui/failureMessages";
import { ENGINE_MISSING_TEXT } from "./ui/scanStateStrings";
import { TEXT_CLOUD_KEY } from "./ui/strings";
import { userMessage } from "./ui/userMessage";

/**
 * The engine status line. A missing note from the last call wins: that call failed for the reason it names.
 * Otherwise the last engine that answered, or no call yet when nothing is recorded.
 */
export function engineStatusLine(last: LastEngine | null, missing: EngineMissing | null): string {
  if (missing !== null) return ENGINE_MISSING_TEXT[missing];
  if (last === null) return TEXT_CLOUD_KEY.engineStatusNone;
  const engine = last.engine === "local" ? TEXT_CLOUD_KEY.engineStatusLocal : TEXT_CLOUD_KEY.engineStatusCloud;
  return `${TEXT_CLOUD_KEY.engineStatusLast} ${engine}`;
}

/**
 * The origin of a base URL as the settings the host permission check takes. Null when the URL is not an
 * http or https URL; the save step then reports it. port is 0 without an explicit port: the check reads
 * only the scheme and the host.
 */
export function originSettings(baseUrl: string): LocalModelSettings | null {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return {
    scheme: url.protocol === "https:" ? "https" : "http",
    host: url.hostname,
    port: Number(url.port),
    models: defaultModelTable(),
  };
}

/** Notice when the browser refuses the host permission of a setup; names the setup, which is not saved. */
const setupAccessRefusedNotice = (name: string): string =>
  `The browser did not grant access to ${name}. Nothing was saved.`;

/** Notice after Delete when no level used the setup. */
const SETUP_DELETED_NOTICE = "Model removed.";

/** Notice after Delete: names each level that lost an entry with the setup. */
const setupDeletedNotice = (lost: readonly CloudLevel[]): string =>
  lost.length === 0
    ? SETUP_DELETED_NOTICE
    : `${SETUP_DELETED_NOTICE} Removed from: ${lost.map((level) => LEVEL_NAMES[level]).join(", ")}.`;

/** The view before the page opens: no setups, no usage, the auto engine order. */
const EMPTY_LEVEL_LISTS: CloudLevelListsView = {
  setups: [],
  lists: [],
  testResults: [],
  testing: false,
};
export const EMPTY_CLOUD_SETUPS_VIEW: CloudSetupsView = {
  setups: [],
  answeredBy: [],
  usage: [],
  notice: null,
  engineOrder: "auto",
  engineStatus: "",
  levelLists: EMPTY_LEVEL_LISTS,
};

/** Dependencies of the page: storage, the test fetch, the permission API, the panel state, redraw, the usage read and the new setup id. */
export interface CloudSetupsDeps {
  area: StorageArea;
  fetchFn: typeof fetch;
  permissions: HostPermissionsApi;
  state: PanelState;
  draw: () => void;
  loadUsage: () => Promise<AddonModelUsage[]>;
  newId: () => string;
}

/** The page's handlers plus the open action, which loads the page from storage and the usage read. */
export interface CloudSetupsPanelHandlers extends CloudSetupsHandlers {
  onOpen: () => Promise<void>;
}

/** One stored setup as the page shows it: the masked key only, and the levels whose list uses it. */
function rowOf(setup: CloudSetup, store: CloudSetups): CloudSetupRow {
  return {
    id: setup.id,
    name: setup.name,
    kind: setup.kind,
    baseUrl: setup.baseUrl,
    maskedKey: setup.apiKey === "" ? null : maskKey(setup.apiKey),
    levels: CLOUD_LEVELS.filter((level) =>
      store.levels[level].some((entry) => entry.setupId === setup.id),
    ),
  };
}

/** Builds the cloud models page's handlers over the storage, the test fetch, the permission API and the panel state. */
export function cloudSetupsHandlers(deps: CloudSetupsDeps): CloudSetupsPanelHandlers {
  const { area, fetchFn, permissions, state, draw, loadUsage, newId } = deps;

  const current = (): CloudSetupsView => state.cloudSetups ?? EMPTY_CLOUD_SETUPS_VIEW;
  /** Replaces the page view and redraws; the view never holds the raw key. */
  const setView = (view: CloudSetupsView): void => {
    state.cloudSetups = view;
    draw();
  };
  const showNotice = (notice: string): void => setView({ ...current(), notice });

  /** The page view as storage holds it, with the given usage and notice. Test results carry over. */
  async function viewFromStorage(
    usage: readonly AddonModelUsage[],
    notice: string | null,
  ): Promise<CloudSetupsView> {
    const store = await loadCloudSetups(area);
    const answers = await loadAnsweredByLevels(area);
    const engineOrder = await loadEngineOrder(area);
    const engineStatus = engineStatusLine(
      await loadLastEngine(area),
      await loadEngineMissing(area),
    );
    const previous = current().levelLists;
    return {
      setups: store.setups.map((setup) => rowOf(setup, store)),
      answeredBy: CLOUD_LEVELS.flatMap((level) => {
        const answer = answers[level];
        return answer === undefined ? [] : [answeredByText(level, answer)];
      }),
      usage,
      notice,
      engineOrder,
      engineStatus,
      levelLists: {
        setups: store.setups.map(({ id, name, kind }) => ({ id, name, kind })),
        lists: CLOUD_LEVELS.map((level) => ({
          level,
          rows: store.levels[level].map(({ setupId, model }) => ({ setupId, model })),
        })),
        testResults: previous.testResults,
        testing: previous.testing,
      },
    };
  }

  /** Reloads the page from storage and draws it, keeping the usage read at open. */
  const reload = async (notice: string | null): Promise<void> =>
    setView(await viewFromStorage(current().usage, notice));

  /** Starts a storage action from a sync handler; a failure becomes the notice, so nothing rejects. */
  const inBackground = (action: () => Promise<void>): void => {
    void action().catch((err: unknown) => showNotice(userMessage(err)));
  };

  /** The origins to request before a test: the setups the lists use, each once. */
  const testOrigins = (lists: readonly LevelListDraft[]): string[] => {
    const usedIds = new Set(lists.flatMap((list) => list.rows.map((row) => row.setupId)));
    const origins = current()
      .setups.filter((setup) => usedIds.has(setup.id))
      .flatMap((setup) => {
        const settings = originSettings(setup.baseUrl);
        return settings === null ? [] : [originPattern(settings)];
      });
    return [...new Set(origins)];
  };

  /** Ends a test run: drops the testing flag, stores the results when there are some, and shows the notice. */
  const finishTest = (notice: string | null, results: LevelTestResult[] | null): void => {
    const view = current();
    setView({
      ...view,
      notice,
      levelLists: {
        ...view.levelLists,
        testing: false,
        testResults: results ?? view.levelLists.testResults,
      },
    });
  };

  /** One test run. The permission request comes before any await: the browser needs the click gesture. */
  async function runTest(lists: readonly LevelListDraft[]): Promise<void> {
    try {
      // Loopback origins are manifest permissions, always granted; asking again would need a gesture.
      const origins = testOrigins(lists).filter(
        (origin) => !(LOOPBACK_ORIGIN_PATTERNS as readonly string[]).includes(origin),
      );
      const granted =
        origins.length === 0 ||
        (await permissions.request({ origins }).catch(() => false));
      if (!granted) {
        finishTest(failureMessage("permission_missing").message, null);
        return;
      }
      // The run tests the rows as shown, including rows not saved yet. Setups come from storage.
      const store = storeAsShown(await loadCloudSetups(area), lists);
      finishTest(null, await testLevels(store, area, { fetch: fetchFn, permissions }));
    } catch (err) {
      finishTest(userMessage(err), null);
    }
  }

  return {
    async onOpen() {
      try {
        const usage = await loadUsage();
        setView(await viewFromStorage(usage, null));
      } catch (err) {
        setView(await viewFromStorage([], userMessage(err)));
      }
    },

    async onSave(draft: CloudSetupDraft): Promise<boolean> {
      const baseUrl = draft.baseUrl.trim();
      const name = draft.name.trim();      // requestHostPermission is called before any await: the browser needs the click gesture on its call stack.
      const settings = originSettings(baseUrl);
      if (settings !== null) {
        const granted = await requestHostPermission(permissions, settings).catch(() => false);
        if (!granted) {
          showNotice(setupAccessRefusedNotice(name));
          return false;
        }
      }
      try {
        await saveSetup(area, {
          id: draft.id ?? newId(),
          name,
          kind: draft.kind,
          baseUrl,
          apiKey: draft.apiKey.trim(),
        });
      } catch (err) {
        showNotice(userMessage(err));
        return false;
      }
      await reload(TEXT_CLOUD_KEY.saved);
      return true;
    },

    async onDelete(id: string): Promise<void> {
      try {
        const lost = await deleteSetup(area, id);
        await reload(setupDeletedNotice(lost));
      } catch (err) {
        showNotice(userMessage(err));
      }
    },

    onEngineOrder(order) {
      inBackground(async () => {
        await saveEngineOrder(area, order);
        await reload(null);
      });
    },

    onBack() {
      state.settingsPage = null;
      draw();
    },

    levelLists: {
      onSave(level, rows) {
        inBackground(async () => {
          await saveLevel(area, level, rows);
          await reload(TEXT_CLOUD_KEY.saved);
        });
      },
      onTest(lists) {
        // A run in progress starts nothing new. The flag is set before the run, so a second click sees it.
        if (current().levelLists.testing) return;
        setView({ ...current(), levelLists: { ...current().levelLists, testing: true } });
        inBackground(() => runTest(lists));
      },
    },
  };
}
