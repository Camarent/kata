/**
 * Side panel local model section: the server address, port and model name, the last probe answer,
 * the settings form and the permission button. The handlers save through localModel.ts and ask the
 * browser for the loopback permission; the section's markup is the Preact component in
 * ui/panel/LocalModelForm.tsx, re-exported here.
 */

import type { PanelState } from "./sidepanel";
import {
  DEFAULT_LOCAL_MODEL_SETTINGS,
  LocalModelSettingsError,
  loadLocalModelSettings,
  probeModel,
  saveLocalModelSettings,
  type LocalModelSettings,
  type ProbeResult,
} from "./localModel";
import { requestHostPermission, type LoopbackPermissionsApi } from "./localModelPermission";
import type { StorageArea } from "./tokenStore";
import type { LocalModelHandlers, LocalModelView } from "./ui/panel/LocalModelForm";
import { userMessage } from "./ui/userMessage";

// The section's markup, its view types and its text helpers live in the Preact component module; this module owns the handlers and re-exports them.
export {
  UNENCRYPTED_HOST_WARNING,
  localModelStatusText,
  needsUnencryptedWarning,
  renderLocalModelSettings,
  type LocalModelHandlers,
  type LocalModelView,
} from "./ui/panel/LocalModelForm";

/** Notice shown after a save succeeded. */
export const LOCAL_MODEL_SAVED_NOTICE = "Saved.";

/** Notice shown when the form turns the local model on without a model name. */
const NEEDS_MODEL_NAME_NOTICE = "Pick a model name before you turn on the local model.";

/** Text for each failure code the core stores on a failed modelhost job. */
const JOB_FAILURE_TEXT = new Map<string, string>([
  ["relay_offline", "The PC worker is offline. Start it and try again."],
  ["relay_timeout", "The PC worker did not answer in time."],
  ["model_error", "The local model returned an error."],
  ["provider_unavailable", "No local model provider is available on the PC worker."],
  ["no_cloud_key", "No Anthropic key: add yours in the add-on under Settings, Cloud key."],
]);

/** Text for a failed job whose code is missing or not in JOB_FAILURE_TEXT. */
const UNKNOWN_FAILURE_TEXT = "The job failed and gave no reason.";

/** Panel text for a failed modelhost job: the mapped reason for its code, else the unknown-reason text. */
export function jobFailureText(code: string | null): string {
  if (code === null) return UNKNOWN_FAILURE_TEXT;
  return JOB_FAILURE_TEXT.get(code) ?? UNKNOWN_FAILURE_TEXT;
}

/**
 * Turn-on check for a save. A save that leaves the local model off makes no probe. A save with it on
 * needs a model name, then a probe of the form's own server and model; the probe is returned for the view.
 */
async function checkTurnOn(
  settings: LocalModelSettings,
  fetchFn: typeof fetch,
): Promise<{ probe: ProbeResult | null; refusal: string | null }> {
  if (!settings.useLocalModel) return { probe: null, refusal: null };
  if (settings.modelName === "") return { probe: null, refusal: NEEDS_MODEL_NAME_NOTICE };
  const probe = await probeModel(settings, fetchFn);
  return { probe, refusal: probe.ok ? null : probe.errorText };
}

/** Builds the section's handlers over the stored settings, the probe, the permission API and the panel state. */
export function localModelHandlers(deps: {
  area: StorageArea;
  fetchFn: typeof fetch;
  permissions: LoopbackPermissionsApi;
  state: PanelState;
  draw: () => void;
}): LocalModelHandlers {
  const { area, fetchFn, permissions, state, draw } = deps;
  /** The view the section draws; loaded from storage when the panel starts, so it is never missing after boot. */
  const current = (): LocalModelView => state.localModel ?? { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS }, probe: null };

  return {
    async onSave(settings) {
      const { probe, refusal } = await checkTurnOn(settings, fetchFn);
      // A refused turn-on saves the rest of the form with the local model off.
      const toSave = refusal === null ? settings : { ...settings, useLocalModel: false };
      try {
        await saveLocalModelSettings(area, toSave);
        state.localModel = {
          settings: await loadLocalModelSettings(area),
          probe,
          notice: refusal ?? LOCAL_MODEL_SAVED_NOTICE,
          saved: true,
        };
      } catch (err) {
        state.localModel = { ...current(), notice: err instanceof LocalModelSettingsError ? err.message : userMessage(err) };
      }
      draw();
      if (state.localModel !== undefined) state.localModel.saved = false;
    },

    async onCheck() {
      const view = current();
      const probe = await probeModel(view.settings, fetchFn);
      state.localModel = { ...view, probe, notice: probe.ok ? undefined : probe.errorText };
      draw();
    },

    onAllow(host) {
      const view = current();
      // requestHostPermission calls the browser before any await: the click gesture stays valid.
      void requestHostPermission(permissions, { ...view.settings, host }).then(
        (granted) => {
          state.localModel = { ...current(), notice: granted ? "Access granted." : "Access not granted." };
          draw();
        },
        () => {
          state.localModel = { ...current(), notice: "Access not granted." };
          draw();
        },
      );
    },
  };
}


