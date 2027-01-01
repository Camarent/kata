/**
 * Side panel local model section: the server address, port, the last probe answer,
 * and the settings form. The handlers save through localModel.ts and ask the browser for the host
 * permission of a non-loopback host on Save; the section's markup is the Preact component in
 * ui/panel/LocalModelForm.tsx, re-exported here.
 */

import type { ModelhostRequest } from "./messages";
import type { ModelhostEngine } from "./coreClient";
import { loadModelFallback } from "./engineStatus";
import { el } from "./ui/dom";
import { TEXT_MODELS_PAGE } from "./ui/panel/settingsHome";
import {
  failureMessage,
  providerOutcomes,
  type FailureMessage,
} from "./ui/failureMessages";
import type { PanelHandlers } from "./types";
import type { PanelState } from "./sidepanelState";
import {
  DEFAULT_LOCAL_MODEL_SETTINGS,
  LocalModelSettingsError,
  assertSettings,
  loadLocalModelSettings,
  probeModel,
  saveLocalModelSettings,
} from "./localModel";
import {
  requestHostPermission,
  type HostPermissionsApi,
} from "./localModelPermission";
import type { StorageArea } from "./tokenStore";
import { completeFirstRunStep } from "./firstRun";
import type {
  LocalModelHandlers,
  LocalModelView,
} from "./ui/panel/LocalModelForm";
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
const LOCAL_MODEL_SAVED_NOTICE = "Saved.";

/** Failure code of a failed modelhost job that stored no code: the unknown row of the failure table. */
const NO_FAILURE_CODE = "unknown";

/** Notice when the browser refuses the loopback host permission. */
const PERMISSION_REFUSED_NOTICE = failureMessage("permission_refused").message;

/** Notice when the local model server does not answer the model check. */
const PROBE_FAILED_NOTICE = failureMessage("probe_failed").message;

/** A closed Details disclosure that holds the copyable detail text of a failure. */
function failureDetails(message: FailureMessage): HTMLElement {
  const block = el("details", undefined, "modelhost-details");
  block.append(el("summary", "Details"), el("pre", message.details));
  return block;
}

/** Engines the "Use engine" choice offers, in menu order. */
const MODELHOST_ENGINES: ModelhostEngine[] = ["ollama", "strata", "none"];

/** True only for an engine name the modelhost accepts; a select value outside the list is refused. */
function isModelhostEngine(value: string): value is ModelhostEngine {
  return MODELHOST_ENGINES.some((choice) => choice === value);
}

/** Text for one fit figure: yes, no, or unknown when the figure is null or absent. */
function fitText(figure: unknown): string {
  if (figure === true) return "fits";
  if (figure === false) return "does not fit";
  return "unknown";
}

/** One row per measured model from a capabilities document; absent or malformed entries show nothing. */
function renderModelFits(
  capabilities: Record<string, unknown> | undefined,
): HTMLElement {
  const list = el("ul", undefined, "models");
  const models = capabilities?.models;
  if (typeof models !== "object" || models === null) return list;
  for (const [name, entry] of Object.entries(models)) {
    const fields =
      typeof entry === "object" && entry !== null
        ? (entry as Record<string, unknown>)
        : {};
    const text = `${name}: alone ${fitText(fields.fits_alone)}, together ${fitText(fields.fits_together)}`;
    list.append(el("li", text, "model"));
  }
  return list;
}

/**
 * Local model section: Start, Measure, Status and Use engine (with its engine choice). Each button
 * runs one modelhost job and shows its text and the per-model fits; buttons wait while a job runs.
 */
export function renderLocalModel(handlers: PanelHandlers): HTMLElement {
  const section = el("section", undefined, "settings-section local-model");
  section.append(
    el("h3", TEXT_MODELS_PAGE.heading),
    el("p", TEXT_MODELS_PAGE.line, "settings-section-line"),
  );
  const text = el("p", undefined, "modelhost-text");
  const models = el("div", undefined, "modelhost-models");
  const engine = el("select", undefined, "modelhost-engine");
  engine.setAttribute("aria-label", "Engine");
  for (const choice of MODELHOST_ENGINES) engine.append(el("option", choice));
  const actions: HTMLButtonElement[] = [];
  const run = async (request: ModelhostRequest): Promise<void> => {
    for (const button of actions) button.disabled = true;
    text.textContent = "Working...";
    try {
      const result = await handlers.onModelhost(request);
      if (result === "pending") {
        text.textContent = "waiting for the PC worker";
        models.replaceChildren();
      } else if ("failed" in result) {
        const message = failureMessage(
          result.reason ?? NO_FAILURE_CODE,
          providerOutcomes(result.detail ?? []),
        );
        text.textContent = message.message;
        models.replaceChildren(failureDetails(message));
      } else {
        text.textContent = result.text;
        models.replaceChildren(renderModelFits(result.capabilities));
      }
    } catch (err) {
      text.textContent = userMessage(err);
      models.replaceChildren();
    } finally {
      for (const button of actions) button.disabled = false;
    }
  };
  const button = (
    label: string,
    className: string,
    request: () => ModelhostRequest | null,
  ): HTMLButtonElement => {
    const node = el("button", label, `btn ${className}`);
    node.type = "button";
    node.addEventListener("click", () => {
      const built = request();
      if (built !== null) void run(built);
    });
    actions.push(node);
    return node;
  };
  const useEngine = button("Use engine", "modelhost-use", () =>
    isModelhostEngine(engine.value)
      ? { action: "use", engine: engine.value }
      : null,
  );
  // The engine choice and Use engine share one row (modelhost-engine-row) so Use engine never wraps below its select.
  const engineRow = el("div", undefined, "modelhost-engine-row");
  engineRow.append(engine, useEngine);
  // Start, Measure and Status share one wrapping row (modelhost-actions) so their labels never overflow a narrow panel.
  const actionRow = el("div", undefined, "modelhost-actions");
  actionRow.append(
    button("Start", "modelhost-start", () => ({ action: "start" })),
    button("Measure", "modelhost-measure", () => ({ action: "measure" })),
    button("Status", "modelhost-status", () => ({ action: "status" })),
  );
  section.append(
    actionRow,
    engineRow,
    text,
    models,
  );
  return section;
}

/** Builds the section's handlers over the stored settings, the probe, the permission API and the panel state. */
export function localModelHandlers(deps: {
  area: StorageArea;
  fetchFn: typeof fetch;
  permissions: HostPermissionsApi;
  state: PanelState;
  draw: () => void;
}): LocalModelHandlers {
  const { area, fetchFn, permissions, state, draw } = deps;
  /** The view the section draws; loaded from storage when the panel starts, so it is never missing after boot. */
  const current = (): LocalModelView =>
    state.localModel ?? {
      settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS },
      probe: null,
    };

  return {
    async onSave(settings) {
      // Validation is synchronous and comes first: a refused value asks the browser for nothing.
      // The permission request comes next, with no await before it: the browser needs the click gesture.
      // A refusal, or a rejected request, saves nothing and changes no setting.
      try {
        assertSettings(settings);
        const granted = await requestHostPermission(
          permissions,
          settings,
        ).catch(() => false);
        if (!granted) {
          state.localModel = {
            ...current(),
            notice: PERMISSION_REFUSED_NOTICE,
          };
          draw();
          return;
        }
        // A failed probe never blocks the save.
        const probe = await probeModel(settings, fetchFn, permissions);
        await saveLocalModelSettings(area, settings);
        // A model saved in a run on completes the model step now, not at the next panel open.
        if (state.firstRun != null) state.firstRun = await completeFirstRunStep(area, "model");
        state.localModel = {
          settings: await loadLocalModelSettings(area),
          probe,
          fallback: await loadModelFallback(area),
          notice: LOCAL_MODEL_SAVED_NOTICE,
          saved: true,
        };
      } catch (err) {
        state.localModel = {
          ...current(),
          notice:
            err instanceof LocalModelSettingsError
              ? err.message
              : userMessage(err),
        };
      }
      draw();
      if (state.localModel !== undefined) state.localModel.saved = false;
    },

    async onCheck() {
      const view = current();
      const probe = await probeModel(view.settings, fetchFn, permissions);
      state.localModel = {
        ...view,
        probe,
        notice: probe.ok ? undefined : PROBE_FAILED_NOTICE,
      };
      draw();
    },
  };
}
