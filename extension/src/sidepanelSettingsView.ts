import type { AllowedSource } from "./coreClientTypes";
import { CoreClient, type BearerSource } from "./coreClient";
import { REQUEST_TIMEOUT_MS } from "./config";
import type { PanelHandlers, Session, SettingsPageHandlers } from "./types";
import { el } from "./ui/dom";
import { keptElement, syncChildren } from "./ui/jsx/keptHosts";
import type { SettingsPage } from "./ui/panel/settingsHome";
import { DEFAULT_REMINDER_SETTINGS } from "./reminder";
import { routeScreen } from "./ui/panel/router";
import { statusText } from "./ui/panel/statusText";
import { drawScreen } from "./ui/panel/screens";
import { renderCloudSetupsPage } from "./ui/panel/CloudSetupsPage";
import { EMPTY_CLOUD_SETUPS_VIEW } from "./sidepanelCloudSetups";
import {
  renderSettingsAppearance,
  renderSettingsJokes,
  renderSettingsSites,
} from "./ui/panel/settingsPages";
import { renderSettingsAllowlist, type AllowlistProps } from "./ui/panel/settingsAllowlist";
import { renderTranscripts, type TranscriptsProps } from "./ui/panel/transcripts";
import {
  acceptStudyOffer,
  dismissStudyOffer,
  getStudyTranscriptOffers,
  postStudyTranscript,
} from "./coreClientStudyFront";
import {
  renderSettingsConnection,
  renderSignOutConfirm,
} from "./ui/panel/settingsAccount";
import {
  renderLocalModel,
  renderLocalModelSettings,
} from "./sidepanelLocalModel";
import { courseForConcepts } from "./sidepanelCourse";
import { wrongConceptIds } from "./ui/panel/examResult";
import type { PanelState, SettingsView } from "./sidepanelState";
import { EXAM_MODE_TEXT, TEXT_SETTINGS_SITES } from "./ui/strings";
import { renderSettingsUsage, type UsageActions } from "./ui/panel/settingsUsage";
import { priceOf, type PriceEdits, type TokenRow } from "./prices";
import { RESCAN_AUTO_PARTS_DEFAULT } from "./settingsStore";

/** Back label of the Models page; the sites page uses the same word. */
const [, , , MODELS_BACK] = TEXT_SETTINGS_SITES;

/** Device label the connection page shows: the panel keeps no per-device name, so it names the browser. */
const CONNECTION_DEVICE_LABEL = "This browser";

/** True for the exam mode error notices (core unreachable, idle end) that the panel shows under the exam switch. */
export function isExamModeError(status: PanelState["status"]): boolean {
  return (
    status.kind === "notice" &&
    (status.text === EXAM_MODE_TEXT.errorCore ||
      status.text === EXAM_MODE_TEXT.errorIdle)
  );
}

/** Use group values before the settings state holds them: no limit, no edits, the default automatic parts. */
const EMPTY_USAGE: NonNullable<SettingsView["usage"]> = {
  limitUsd: null,
  prices: {},
  rescanAutoParts: RESCAN_AUTO_PARTS_DEFAULT,
};

/** Used models with no price, each once; the use page lists them so a price can be set. */
function unpricedModels(rows: readonly TokenRow[], prices: PriceEdits): string[] {
  return [...new Set(rows.filter((row) => priceOf(row.model, prices) === null).map((row) => row.model))];
}

/** Stands in for the use page actions when the panel wires none: the page draws, its saves do nothing. */
const INERT_USAGE_ACTIONS: UsageActions = {
  onSaveLimit: () => undefined,
  onSavePrice: () => undefined,
  onRemovePrice: () => undefined,
  onSaveParts: () => undefined,
};

/**
 * A store-backed settings page (connection, sites, jokes, appearance) or the sign-out confirm; null when
 * the open page is not one of them, so the caller falls through to the home.
 */
function settingsSubpage(
  state: PanelState,
  settings: SettingsView,
  handlers: SettingsPageHandlers,
): HTMLElement | null {
  const onBack = () => handlers.onBack();
  switch (state.settingsPage) {
    case "connection": {
      if (state.signOutConfirm != null) {
        return renderSignOutConfirm(
          {
            unsynced: state.link?.unsynced ?? 0,
            failed: state.signOutConfirm.failed,
          },
          {
            onConfirm: () => handlers.onSignOutConfirm(),
            onCancel: () => handlers.onSignOutCancel(),
          },
        );
      }
      const view = renderSettingsConnection(
        {
          baseUrl: state.session?.baseUrl ?? "",
          deviceLabel: CONNECTION_DEVICE_LABEL,
          serverUp: state.link?.serverUp !== false,
        },
        {
          onSignOut: () => handlers.onSignOutOpen(),
          onChangeServer: () => handlers.onChangeServer(),
          onDisconnect: () => handlers.onDisconnect(),
          onBack,
        },
      );
      // Notices and errors (e.g. a refused Disconnect) show on the page that holds the button.
      // Exam mode errors already show under the exam switch above the tabs, so they are not repeated here.
      // The view host is kept across draws, so a status line from the last draw is replaced, not doubled.
      view.querySelector(":scope > p.status")?.remove();
      if (
        (state.status.kind === "notice" || state.status.kind === "error") &&
        !isExamModeError(state.status)
      ) {
        view.append(el("p", statusText(state.status), "status"));
      }
      return view;
    }
    case "sites":
      return renderSettingsSites(
        { sites: settings.sites, error: state.sitesError ?? null },
        {
          onRemove: (site) => void handlers.onRemoveSite(site),
          onAdd: () => void handlers.onAddSite(),
          onBack,
        },
      );
    case "jokes":
      return renderSettingsJokes(
        {
          enabled: settings.jokesEnabled,
          intervalHours: settings.jokeIntervalHours,
        },
        {
          onToggle: (enabled) => void handlers.onToggleJokes(enabled),
          onInterval: (hours) => void handlers.onJokeInterval(hours),
          onBack,
        },
      );
    case "appearance":
      return renderSettingsAppearance(
        { theme: settings.theme },
        { onTheme: (theme) => void handlers.onTheme(theme), onBack },
      );
    case "usage": {
      const usage = settings.usage ?? EMPTY_USAGE;
      return renderSettingsUsage(
        {
          limitUsd: usage.limitUsd,
          prices: usage.prices,
          rescanAutoParts: usage.rescanAutoParts,
          usedModels: unpricedModels(state.monthUse?.rows ?? [], usage.prices),
        },
        handlers.usage ?? INERT_USAGE_ACTIONS,
        onBack,
      );
    }
    default:
      return null;
  }
}

/**
 * Models page: the local model buttons, the settings form when wired, and Back to the settings home.
 * The page wrapper and the local model section are kept across draws of the same screen: the section
 * holds the result text of a modelhost job, so a redraw while the job runs keeps the result to show.
 * The settings form host is not moved out of the wrapper on a redraw and keeps its focus.
 */
function modelsPage(state: PanelState, handlers: PanelHandlers): HTMLElement {
  const page = keptElement("models-page", () => el("div", undefined, "models-page"));
  const children: HTMLElement[] = [keptElement("local-model", () => renderLocalModel(handlers))];
  if (handlers.localModel !== undefined)
    children.push(renderLocalModelSettings(state.localModel, handlers.localModel));
  const back = el("button", MODELS_BACK, "btn models-back");
  back.type = "button";
  back.addEventListener("click", () => handlers.settingsPages?.onBack());
  children.push(back);
  syncChildren(page, children);
  return page;
}

/** Allowed sources page rows: trusted and pending sources split by status; undefined while the list loads. */
function allowlistProps(sources: readonly AllowedSource[] | null | undefined): AllowlistProps | undefined {
  if (sources === undefined || sources === null) return undefined;
  return {
    // Only tier 2 is drawn as tier 2; every other tier reads as tier 1.
    trusted: sources
      .filter((source) => source.status === "trusted")
      .map((source) => ({ id: source.id, host: source.host, tier: source.tier === 2 ? 2 : 1 })),
    pending: sources
      .filter((source) => source.status === "pending")
      .map((source) => ({ id: source.id, host: source.host })),
  };
}

/** Transcript screen props over the core client: each call is one transcript client method. */
function transcriptProps(client: CoreClient, onBack: () => void): TranscriptsProps {
  return {
    send: async (text) => (await postStudyTranscript(client, { text })).job_id,
    fetchOffers: (jobId) => getStudyTranscriptOffers(client, jobId),
    accept: (offerId) => acceptStudyOffer(client, offerId),
    dismiss: (offerId) => dismissStudyOffer(client, offerId),
    onBack,
  };
}

/** A core client over the open session, carrying the session bearer; null when signed out. */
function sessionClient(session: Session | null, bearer: BearerSource | undefined): CoreClient | null {
  if (session === null) return null;
  // Wrapped: the transport calls fetchImpl as a method, and a bare window fetch throws "Illegal invocation" then.
  return new CoreClient({
    baseUrl: session.baseUrl,
    ...(bearer === undefined ? {} : { auth: bearer }),
    timeoutMs: REQUEST_TIMEOUT_MS,
    fetchImpl: (input, init) => fetch(input, init),
  });
}

/**
 * Settings tab: the Models page, the ignored list or cloud key page when open, else the settings home.
 * The tab wrapper is kept across draws of the same screen, and its child is synced, so a kept screen
 * host inside it is not moved out on a redraw.
 */
export function renderSettingsView(
  state: PanelState,
  handlers: PanelHandlers,
): HTMLElement {
  const tab = keptElement("settings-tab", () => el("div", undefined, "settings-tab"));
  if (state.settingsPage === "models") {
    syncChildren(tab, [modelsPage(state, handlers)]);
    return tab;
  }
  if (state.settingsPage === "ignored" && handlers.ignoredList !== undefined) {
    syncChildren(tab, [
      routeScreen(
        "ignored-list",
        { rows: state.ignored ?? [] },
        handlers.ignoredList,
      ),
    ]);
    return tab;
  }
  if (state.settingsPage === "cloudKey" && handlers.cloudKey !== undefined) {
    // Kept across draws, so a redraw while the setup form is open keeps its typed values and focus.
    const page = keptElement("cloud-setups-page", () => el("div", undefined, "cloud-setups-page"));
    syncChildren(tab, [renderCloudSetupsPage(state.cloudSetups ?? EMPTY_CLOUD_SETUPS_VIEW, handlers.cloudKey, page)]);
    return tab;
  }
  if (state.settingsPage === "transcripts") {
    const transcriptClient = sessionClient(state.session, handlers.bearer);
    if (transcriptClient !== null && state.session !== null) {
      syncChildren(tab, [renderTranscripts(transcriptProps(transcriptClient, () => handlers.settingsPages?.onBack()))]);
      return tab;
    }
  }
  if (state.settingsPage === "allowlist") {
    // Created before the draw, so the typed address and the drawn form share one object from the first keystroke.
    state.quizSourceAdd ??= { address: "", busy: false, notice: null };
    syncChildren(tab, [
      renderSettingsAllowlist(allowlistProps(state.allowlist), state.quizSourceAdd, {
        onBack: () => handlers.settingsPages?.onBack(),
        onTrust: (sourceId) => {
          void handlers.onTrustSource?.(sourceId);
        },
        onRemove: (sourceId) => {
          void handlers.onRemoveSource?.(sourceId);
        },
        onAddressInput: (address) => handlers.quizSourceAdd?.setAddress(address),
        onRefuseAddress: () => handlers.quizSourceAdd?.refuse(),
        onAddQuizSource: (url) => {
          void handlers.quizSourceAdd?.add(url);
        },
      }),
    ]);
    return tab;
  }
  if (state.settings !== undefined && handlers.settingsPages !== undefined) {
    const subpage = settingsSubpage(
      state,
      state.settings,
      handlers.settingsPages,
    );
    if (subpage !== null) {
      syncChildren(tab, [subpage]);
      return tab;
    }
  }
  if (state.examScreen?.kind === "entry" && handlers.examEntry !== undefined) {
    syncChildren(tab, [
      routeScreen(
        "exam-result-entry",
        { failed: state.examScreen.failed },
        handlers.examEntry,
      ),
    ]);
    return tab;
  }
  if (
    state.examScreen?.kind === "result" &&
    handlers.examResult !== undefined
  ) {
    const { result, confirmFailed, openError } = state.examScreen;
    const itemsCourse =
      courseForConcepts(state.courses, wrongConceptIds(result)) !== undefined;
    syncChildren(tab, [
      routeScreen(
        "exam-result",
        {
          result,
          failed: confirmFailed === true,
          itemsCourse,
          ...(openError === undefined ? {} : { openError }),
        },
        handlers.examResult,
      ),
    ]);
    return tab;
  }
  if (
    state.examScreen?.kind === "em-result" &&
    handlers.examModeResult !== undefined
  ) {
    syncChildren(tab, [
      drawScreen("em-result", state.examScreen.result, handlers.examModeResult),
    ]);
    return tab;
  }
  if (
    state.examScreen?.kind === "em-proposals" &&
    handlers.examModeProposals !== undefined
  ) {
    syncChildren(tab, [
      drawScreen(
        "em-proposals",
        { rows: state.examScreen.rows, reason: state.examScreen.reason },
        handlers.examModeProposals,
      ),
    ]);
    return tab;
  }
  if (state.examScreen?.kind === "em-import" && handlers.examModeImport !== undefined) {
    syncChildren(tab, [drawScreen("em-import", state.examScreen.view, handlers.examModeImport)]);
    return tab;
  }
  const open = (page: SettingsPage) => {
    void handlers.onOpenSettingsPage?.(page);
  };
  // The transcript link is drawn only when the session is open.
  const transcriptLink = state.session === null ? {} : { onTranscripts: () => open("transcripts") };
  // The daily reminder switch is drawn only when the panel wires its handlers.
  const reminder = handlers.reminder;
  const notify =
    reminder === undefined
      ? {}
      : {
          notify: {
            settings: state.reminder ?? DEFAULT_REMINDER_SETTINGS,
            requestNotifications: reminder.requestNotifications,
            saveSettings: reminder.save,
          },
        };
  syncChildren(tab, [
    routeScreen("settings-home", undefined, {
      onOpen: open,
      ...transcriptLink,
      ...notify,
    }),
  ]);
  return tab;
}
