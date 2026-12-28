/**
 * Cloud key page of the Settings tab: open, save, test and clear the user's cloud key, and save the
 * provider settings and the engine order with it. The handlers keep only the masked key in the panel
 * state; the raw key goes straight to storage. The page's markup is the Preact component in
 * ui/panel/CloudKeyForm.tsx.
 */

import type { CloudFetch } from "./cloudAdapters";
import { testCloudKey, type CloudKeyTest } from "./cloudCall";
import { clearCloudKey, loadCloudKey, maskKey, saveCloudKey } from "./cloudKey";
import type { AddonModelUsage } from "./coreClientUsage";
import { loadEngineOrder, saveEngineOrder } from "./engineOrder";
import { defaultModelTable } from "./modelLevels";
import {
  loadEngineMissing,
  loadLastEngine,
  type EngineMissing,
  type LastEngine,
} from "./engineStatus";
import type { LocalModelSettings } from "./localModel";
import {
  requestHostPermission,
  type LoopbackPermissionsApi,
} from "./localModelPermission";
import { isLoopbackHost } from "./loopbackHost";
import type { PanelState } from "./sidepanelState";
import type { StorageArea } from "./tokenStore";
import {
  EMPTY_CLOUD_KEY_VIEW,
  type CloudKeyDraft,
  type CloudKeyHandlers,
  type CloudKeyView,
} from "./ui/panel/CloudKeyForm";
import { failureMessage } from "./ui/failureMessages";
import { ENGINE_MISSING_TEXT } from "./ui/scanStateStrings";
import { TEXT_CLOUD_KEY } from "./ui/strings";
import { userMessage } from "./ui/userMessage";

/** Notice text for each key test result. */
const TEST_NOTICE: Record<CloudKeyTest, string> = {
  ok: TEXT_CLOUD_KEY.testOk,
  auth: failureMessage("key_rejected").message,
  no_credit: failureMessage("no_credit").message,
  model: TEXT_CLOUD_KEY.testModel,
  unreachable: failureMessage("network").message,
};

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

/** Dependencies of the page: storage, the test fetch, the permission API, the panel state, redraw and the usage read. */
interface CloudKeyDeps {
  area: StorageArea;
  fetchFn: CloudFetch;
  permissions: LoopbackPermissionsApi;
  state: PanelState;
  draw: () => void;
  loadUsage: () => Promise<AddonModelUsage[]>;
}

/**
 * The page view as storage holds it: the stored key's mask and provider settings (the defaults when no
 * key is stored), the engine order, and the given usage and notice.
 */
async function viewFromStorage(
  area: StorageArea,
  usage: AddonModelUsage[],
  notice: string | null,
): Promise<CloudKeyView> {
  const stored = await loadCloudKey(area);
  const engineOrder = await loadEngineOrder(area);
  const engineStatus = engineStatusLine(await loadLastEngine(area), await loadEngineMissing(area));
  if (stored === null) {
    return {
      ...EMPTY_CLOUD_KEY_VIEW,
      usage,
      notice,
      settings: { ...EMPTY_CLOUD_KEY_VIEW.settings, engineOrder },
      engineStatus,
    };
  }
  return {
    masked: maskKey(stored.apiKey),
    usage,
    notice,
    settings: {
      kind: stored.kind,
      model: stored.model,
      baseUrl: stored.baseUrl,
      engineOrder,
    },
    engineStatus,
  };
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

/** Builds the cloud key page's handlers over the storage, the test fetch, the permission API and the panel state. */
export function cloudKeyHandlers(deps: CloudKeyDeps): CloudKeyHandlers {
  const { area, fetchFn, permissions, state, draw, loadUsage } = deps;

  /** Replaces the page view and redraws; the view never holds the raw key. */
  const setView = (view: CloudKeyView): void => {
    state.cloudKey = view;
    draw();
  };
  const currentView = (): CloudKeyView =>
    state.cloudKey ?? EMPTY_CLOUD_KEY_VIEW;
  /** Keeps the current view and shows one notice. */
  const showNotice = (notice: string): void =>
    setView({ ...currentView(), notice });

  return {
    async onOpen() {
      try {
        const usage = await loadUsage();
        setView(await viewFromStorage(area, usage, null));
      } catch (err) {
        setView(await viewFromStorage(area, [], userMessage(err)));
      }
      state.settingsPage = "cloudKey";
      draw();
    },

    async onSave(draft: CloudKeyDraft): Promise<boolean> {
      const key = draft.apiKey.trim();
      const baseUrl = draft.baseUrl.trim();
      const settings = originSettings(baseUrl);
      // An OpenAI-compatible server on loopback may run without a key; checkCloudSettings allows that too.
      const keyOptional =
        draft.kind === "openai" &&
        settings !== null &&
        isLoopbackHost(settings.host);
      if (key === "" && !keyOptional) {
        showNotice(TEXT_CLOUD_KEY.emptyKey);
        return false;
      }
      if (draft.model.trim() === "") {
        showNotice(TEXT_CLOUD_KEY.emptyModel);
        return false;
      }
      // requestHostPermission is called before any await: the browser needs the click gesture on its call stack.
      if (settings !== null) {
        const granted = await requestHostPermission(
          permissions,
          settings,
        ).catch(() => false);
        if (!granted) {
          showNotice(TEXT_CLOUD_KEY.needsAccess);
          return false;
        }
      }
      try {
        await saveCloudKey(area, key, baseUrl, {
          kind: draft.kind,
          model: draft.model.trim(),
        });
        await saveEngineOrder(area, draft.engineOrder);
      } catch (err) {
        showNotice(userMessage(err));
        return false;
      }
      setView(
        await viewFromStorage(area, currentView().usage, TEXT_CLOUD_KEY.saved),
      );
      return true;
    },

    async onTest() {
      const view = currentView();
      if (view.masked === null) {
        showNotice(TEXT_CLOUD_KEY.noKeyToTest);
        return;
      }
      // requestHostPermission is called before any await: the browser needs the click gesture on its call stack.
      const settings = originSettings(view.settings.baseUrl);
      if (settings !== null) {
        const granted = await requestHostPermission(permissions, settings).catch(() => false);
        if (!granted) {
          showNotice(failureMessage("permission_missing").message);
          return;
        }
      }
      const stored = await loadCloudKey(area);
      if (stored === null) {
        showNotice(TEXT_CLOUD_KEY.noKeyToTest);
        return;
      }
      showNotice(TEST_NOTICE[await testCloudKey(fetchFn, stored)]);
    },

    async onClear() {
      try {
        await clearCloudKey(area);
      } catch (err) {
        showNotice(userMessage(err));
        return;
      }
      setView(
        await viewFromStorage(
          area,
          currentView().usage,
          TEXT_CLOUD_KEY.cleared,
        ),
      );
    },

    onBack() {
      state.settingsPage = null;
      draw();
    },
  };
}
