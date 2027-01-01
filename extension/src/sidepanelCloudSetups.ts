/**
 * Cloud models page of the Settings tab: open the page, save and delete setups, set the engine order,
 * save the Quick and Strong lists and test them. The handlers keep only masked keys in the panel state;
 * the raw key goes straight to storage. The page's markup is the Preact component in
 * ui/panel/CloudSetupsPage.tsx.
 */

import { deleteSetup, saveLevel, saveSetup, type CloudLevel } from "./cloudSetups";
import type { AddonModelUsage } from "./coreClientUsage";
import { saveEngineOrder } from "./engineOrder";
import { requestHostPermission, type HostPermissionsApi } from "./localModelPermission";
import type { PanelState } from "./sidepanelState";
import type { StorageArea } from "./tokenStore";
import { completeFirstRunStep } from "./firstRun";
import { LEVEL_NAMES, type CloudLevelListsView } from "./ui/panel/CloudLevelLists";
import type { CloudSetupDraft, CloudSetupsHandlers, CloudSetupsView } from "./ui/panel/CloudSetupsPage";
import { TEXT_CLOUD_KEY } from "./ui/strings";
import { userMessage } from "./ui/userMessage";
import { originSettings, runTest, type CloudSetupsTestDeps } from "./sidepanelCloudSetupsTest";
import { viewFromStorage } from "./sidepanelCloudSetupsView";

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
  const loadView = (usage: readonly AddonModelUsage[], notice: string | null): Promise<CloudSetupsView> =>
    viewFromStorage(area, usage, notice, current().levelLists);
  /** Reloads the page from storage and draws it, keeping the usage read at open. */
  const reload = async (notice: string | null): Promise<void> => setView(await loadView(current().usage, notice));

  /** Starts a storage action from a sync handler; a failure becomes the notice, so nothing rejects. */
  const inBackground = (action: () => Promise<void>): void => {
    void action().catch((err: unknown) => showNotice(userMessage(err)));
  };
  const testDeps: CloudSetupsTestDeps = { area, fetchFn, permissions, current, setView };

  return {
    async onOpen() {
      try {
        const usage = await loadUsage();
        setView(await loadView(usage, null));
      } catch (err) {
        setView(await loadView([], userMessage(err)));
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
      // A saved model completes the model step now, while a run is on.
      if (state.firstRun != null) state.firstRun = await completeFirstRunStep(area, "model");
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
        inBackground(() => runTest(testDeps, lists));
      },
    },
  };
}
