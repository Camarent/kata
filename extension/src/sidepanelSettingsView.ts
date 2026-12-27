import type { AllowedSource } from "./coreClientTypes";
import { CoreClient, putStudyProfile } from "./coreClient";
import { REQUEST_TIMEOUT_MS } from "./config";
import type { PanelHandlers, Session, SettingsPageHandlers } from "./types";
import { el } from "./ui/dom";
import { keptElement, syncChildren } from "./ui/jsx/keptHosts";
import type { SettingsPage } from "./ui/panel/settingsHome";
import { routeScreen } from "./ui/panel/router";
import { statusText } from "./ui/panel/statusText";
import { drawScreen } from "./ui/panel/screens";
import { renderCloudKeySettings } from "./ui/panel/CloudKeyForm";
import {
  renderSettingsAppearance,
  renderSettingsJokes,
  renderSettingsSites,
} from "./ui/panel/settingsPages";
import { renderSettingsAllowlist, type AllowlistProps } from "./ui/panel/settingsAllowlist";
import { renderTranscripts, unmountTranscripts, type TranscriptsProps } from "./ui/panel/transcripts";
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
    default:
      return null;
  }
}

/**
 * Models page: the local model buttons, the settings form when wired, and Back to the settings home.
 * The page wrapper is kept across draws of the same screen, so the kept settings form host is not
 * moved out of it on a redraw and keeps its focus.
 */
function modelsPage(state: PanelState, handlers: PanelHandlers): HTMLElement {
  const page = keptElement("models-page", () => el("div", undefined, "models-page"));
  const children: HTMLElement[] = [renderLocalModel(handlers)];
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

/**
 * The transcript screen kept across panel redraws: the panel redraws every few seconds and rebuilds its DOM,
 * so a screen mounted fresh each time would lose its offers and stop showing the job. Null off the transcripts page.
 */
let transcriptScreen: { baseUrl: string; host: HTMLElement } | null = null;

/** The transcript host for the session: the kept screen while it is for the same base URL, else a new one. */
function transcriptHost(session: Session, client: CoreClient, onBack: () => void): HTMLElement {
  if (transcriptScreen !== null && transcriptScreen.baseUrl === session.baseUrl) return transcriptScreen.host;
  if (transcriptScreen !== null) unmountTranscripts(transcriptScreen.host);
  const host = renderTranscripts(transcriptProps(client, onBack));
  transcriptScreen = { baseUrl: session.baseUrl, host };
  return host;
}

/** A core client over the open session, for the settings home's profile calls; null when signed out. */
function sessionClient(session: Session | null): CoreClient | null {
  if (session === null) return null;
  // Wrapped: the transport calls fetchImpl as a method, and a bare window fetch throws "Illegal invocation" then.
  return new CoreClient({ baseUrl: session.baseUrl, timeoutMs: REQUEST_TIMEOUT_MS, fetchImpl: (input, init) => fetch(input, init) });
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
  if (state.settingsPage !== "transcripts" && transcriptScreen !== null) {
    unmountTranscripts(transcriptScreen.host);
    transcriptScreen = null;
  }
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
    syncChildren(tab, [renderCloudKeySettings(state.cloudKey, handlers.cloudKey)]);
    return tab;
  }
  if (state.settingsPage === "transcripts") {
    const transcriptClient = sessionClient(state.session);
    if (transcriptClient !== null && state.session !== null) {
      syncChildren(tab, [transcriptHost(state.session, transcriptClient, () => handlers.settingsPages?.onBack())]);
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
        state.examScreen.rows,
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
  // The notifications switch draws once the study profile is loaded: its save goes through the profile client method.
  const profile = state.studyProfile;
  const client = profile == null ? null : sessionClient(state.session);
  // The transcript link needs the session client; it is drawn only when the session is open.
  const transcriptLink = sessionClient(state.session) === null ? {} : { onTranscripts: () => open("transcripts") };
  syncChildren(tab, [
    routeScreen("settings-home", undefined, {
      onOpen: open,
      ...transcriptLink,
      ...(profile == null || client === null
        ? {}
        : {
            notify: {
              profile,
              // Runs inside the switch's click handler, where Chrome grants the user gesture the request needs.
              requestNotifications: () => Notification.requestPermission().then((permission) => permission === "granted"),
              saveProfile: (next) => putStudyProfile(client, next),
            },
          }),
    }),
  ]);
  return tab;
}
