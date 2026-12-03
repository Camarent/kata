/**
 * Side panel local model section: the server address, port and model name, the last probe answer,
 * the settings form and the permission button. The handlers save through localModel.ts and ask the
 * browser for the loopback permission; the render functions own no state.
 */

import type { PanelState } from "./sidepanel";
import {
  DEFAULT_LOCAL_MODEL_SETTINGS,
  loadLocalModelSettings,
  localModelUrl,
  probeModel,
  saveLocalModelSettings,
  type LocalModelSettings,
  type ProbeResult,
} from "./localModel";
import { requestLoopbackPermission, type LoopbackPermissionsApi } from "./localModelPermission";
import type { StorageArea } from "./tokenStore";
import { button, el } from "./ui/dom";

/** Notice shown after a save succeeded. */
export const LOCAL_MODEL_SAVED_NOTICE = "Saved.";

/**
 * What the local model section shows: the stored settings, the last probe, and the last notice.
 * saved is set by a successful save; the next panel draw reads it once (the stored values win that draw) and clears it.
 */
export interface LocalModelView {
  settings: LocalModelSettings;
  probe: ProbeResult | null;
  notice?: string;
  saved?: boolean;
}

/** The section's actions. onSave resolves when the save finished or was refused (the notice says which). */
export interface LocalModelHandlers {
  onSave: (settings: LocalModelSettings) => Promise<void>;
  onCheck: () => Promise<void>;
  onAllow: () => void;
}

/** Text for each failure code the core stores on a failed modelhost job. */
const JOB_FAILURE_TEXT = new Map<string, string>([
  ["relay_offline", "The PC worker is offline. Start it and try again."],
  ["relay_timeout", "The PC worker did not answer in time."],
  ["model_error", "The local model returned an error."],
  ["provider_unavailable", "No local model provider is available on the PC worker."],
]);

/** Text for a failed job whose code is missing or not in JOB_FAILURE_TEXT. */
const UNKNOWN_FAILURE_TEXT = "The job failed and gave no reason.";

/** Panel text for a failed modelhost job: the mapped reason for its code, else the unknown-reason text. */
export function jobFailureText(code: string | null): string {
  if (code === null) return UNKNOWN_FAILURE_TEXT;
  return JOB_FAILURE_TEXT.get(code) ?? UNKNOWN_FAILURE_TEXT;
}

/** Answer line for the last probe: yes with the model name, no with its fixed error text, or not checked. */
export function localModelStatusText(probe: ProbeResult | null): string {
  if (probe === null) return "Not checked yet.";
  return probe.ok ? `Answers: yes (model ${probe.model})` : `Answers: no. ${probe.errorText}`;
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
      try {
        await saveLocalModelSettings(area, settings);
        state.localModel = {
          settings: await loadLocalModelSettings(area),
          probe: null,
          notice: LOCAL_MODEL_SAVED_NOTICE,
          saved: true,
        };
      } catch (err) {
        state.localModel = { ...current(), notice: err instanceof Error ? err.message : String(err) };
      }
      draw();
    },

    async onCheck() {
      const view = current();
      const probe = await probeModel(view.settings, fetchFn);
      state.localModel = { ...view, probe, notice: undefined };
      draw();
    },

    onAllow() {
      const view = current();
      // requestLoopbackPermission calls the browser before any await: the click gesture stays valid.
      void requestLoopbackPermission(permissions, view.settings.host).then(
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

/** One labelled input of the settings form; aria-label names it for screen readers. */
function field(label: string, type: string, value: string, className: string): HTMLElement {
  const input = document.createElement("input");
  input.type = type;
  input.value = value;
  input.setAttribute("aria-label", label);
  input.className = className;
  const row = el("label", label, "local-model-field");
  row.append(input);
  return row;
}

/**
 * Local model section of the Settings tab: address, port, model name, the answer line, a check
 * button, the settings form and the permission button. Each button calls one handler.
 */
export function renderLocalModelSettings(view: LocalModelView | undefined, handlers: LocalModelHandlers): HTMLElement {
  const settings = view?.settings ?? DEFAULT_LOCAL_MODEL_SETTINGS;
  const section = el("section", undefined, "local-model-settings");
  section.append(
    el("h3", "Local model server"),
    el("p", `Address: ${localModelUrl(settings, "")}`, "local-model-address"),
    el("p", `Port: ${settings.port}`, "local-model-port"),
    el("p", `Model: ${settings.modelName === "" ? "none chosen" : settings.modelName}`, "local-model-name"),
    el("p", localModelStatusText(view?.probe ?? null), "local-model-status"),
    button("Check model", () => void handlers.onCheck(), "local-model-check"),
  );

  const host = field("Host", "text", settings.host, "local-model-host-input");
  const port = field("Port number", "number", String(settings.port), "local-model-port-input");
  const modelName = field("Model name", "text", settings.modelName, "local-model-model-input");
  const form = el("form", undefined, "local-model-form");
  const save = el("button", "Save settings", "local-model-save");
  save.type = "submit";
  form.append(host, port, modelName, save);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const hostInput = host.querySelector("input");
    const portInput = port.querySelector("input");
    const modelInput = modelName.querySelector("input");
    if (hostInput === null || portInput === null || modelInput === null) return;
    void handlers.onSave({
      scheme: settings.scheme,
      host: hostInput.value.trim(),
      port: Number(portInput.value),
      modelName: modelInput.value.trim(),
      useLocalModel: settings.useLocalModel,
    });
  });

  section.append(
    form,
    button("Allow local access", () => handlers.onAllow(), "local-model-allow"),
    el("p", view?.notice ?? "", "local-model-notice"),
  );
  return section;
}
