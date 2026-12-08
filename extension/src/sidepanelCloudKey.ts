/**
 * Cloud key page of the Settings tab: open, save, test and clear the user's Anthropic key. The
 * handlers keep only the masked key in the panel state; the raw key goes straight to storage.
 * The page's markup is the Preact component in ui/panel/CloudKeyForm.tsx.
 */

import { testCloudKey, type CloudFetch, type CloudKeyTest } from "./cloudCall";
import { clearCloudKey, loadCloudKey, maskKey, saveCloudKey } from "./cloudKey";
import { ANTHROPIC_BASE_URL } from "./config";
import type { AddonModelUsage } from "./coreClientUsage";
import type { LoopbackPermissionsApi } from "./localModelPermission";
import type { PanelState } from "./sidepanelState";
import type { StorageArea } from "./tokenStore";
import type { CloudKeyHandlers, CloudKeyView } from "./ui/panel/CloudKeyForm";
import { failureMessage } from "./ui/failureMessages";
import { TEXT_CLOUD_KEY } from "./ui/strings";
import { userMessage } from "./ui/userMessage";

/** Notice text for each key test result. */
const TEST_NOTICE: Record<CloudKeyTest, string> = {
  ok: TEXT_CLOUD_KEY.testOk,
  auth: failureMessage("bad_key").message,
  unreachable: failureMessage("network").message,
};

/** Dependencies of the page: storage, the test fetch, the permission API, the panel state, redraw and the usage read. */
export interface CloudKeyDeps {
  area: StorageArea;
  fetchFn: CloudFetch;
  permissions: LoopbackPermissionsApi;
  state: PanelState;
  draw: () => void;
  loadUsage: () => Promise<AddonModelUsage[]>;
}

/** The stored key's mask, or null when no key is stored. */
async function storedMask(area: StorageArea): Promise<string | null> {
  const stored = await loadCloudKey(area);
  return stored === null ? null : maskKey(stored.apiKey);
}

/** Builds the cloud key page's handlers over the storage, the test fetch, the permission API and the panel state. */
export function cloudKeyHandlers(deps: CloudKeyDeps): CloudKeyHandlers {
  const { area, fetchFn, permissions, state, draw, loadUsage } = deps;

  /** Replaces the page view and redraws; the view never holds the raw key. */
  const setView = (view: CloudKeyView): void => {
    state.cloudKey = view;
    draw();
  };
  const currentUsage = (): AddonModelUsage[] => state.cloudKey?.usage ?? [];

  return {
    async onOpen() {
      try {
        const usage = await loadUsage();
        setView({ masked: await storedMask(area), usage, notice: null });
      } catch (err) {
        setView({
          masked: await storedMask(area),
          usage: [],
          notice: userMessage(err),
        });
      }
      state.settingsPage = "cloudKey";
      draw();
    },

    async onSave(apiKey) {
      const key = apiKey.trim();
      if (key === "") {
        setView({
          masked: state.cloudKey?.masked ?? null,
          usage: currentUsage(),
          notice: TEXT_CLOUD_KEY.emptyKey,
        });
        return;
      }
      // requestPermission is called before any await: the browser needs the click gesture on its call stack.
      const granted = await permissions
        .request({ origins: [`${ANTHROPIC_BASE_URL}/*`] })
        .catch(() => false);
      if (!granted) {
        setView({
          masked: state.cloudKey?.masked ?? null,
          usage: currentUsage(),
          notice: TEXT_CLOUD_KEY.needsAccess,
        });
        return;
      }
      try {
        await saveCloudKey(area, key);
      } catch (err) {
        setView({
          masked: state.cloudKey?.masked ?? null,
          usage: currentUsage(),
          notice: userMessage(err),
        });
        return;
      }
      setView({
        masked: await storedMask(area),
        usage: currentUsage(),
        notice: TEXT_CLOUD_KEY.saved,
      });
    },

    async onTest() {
      const stored = await loadCloudKey(area);
      if (stored === null) {
        setView({
          masked: null,
          usage: currentUsage(),
          notice: TEXT_CLOUD_KEY.noKeyToTest,
        });
        return;
      }
      const result = await testCloudKey(fetchFn, stored);
      setView({
        masked: maskKey(stored.apiKey),
        usage: currentUsage(),
        notice: TEST_NOTICE[result],
      });
    },

    async onClear() {
      try {
        await clearCloudKey(area);
      } catch (err) {
        setView({
          masked: state.cloudKey?.masked ?? null,
          usage: currentUsage(),
          notice: userMessage(err),
        });
        return;
      }
      setView({
        masked: null,
        usage: currentUsage(),
        notice: TEXT_CLOUD_KEY.cleared,
      });
    },

    onBack() {
      state.settingsPage = null;
      draw();
    },
  };
}
