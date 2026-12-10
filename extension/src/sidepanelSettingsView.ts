import type { PanelHandlers, SettingsPageHandlers } from "./types";
import { el, button } from "./ui/dom";
import { EXAM_MODE_TEXT } from "./ui/strings";
import type { SettingsPage } from "./ui/panel/settingsHome";
import { routeScreen } from "./ui/panel/router";
import { renderExamModeSwitch } from "./ui/panel/examModeSwitch";
import { statusText } from "./ui/panel/statusText";
import { drawScreen } from "./ui/panel/screens";
import { renderCloudKeySettings } from "./ui/panel/CloudKeyForm";
import {
  renderSettingsAppearance,
  renderSettingsConnection,
  renderSettingsJokes,
  renderSettingsSites,
  renderSignOutConfirm,
} from "./ui/panel/settingsPages";
import { renderLocalModel, renderLocalModelSettings } from "./sidepanelLocalModel";
import type { PanelState, SettingsView } from "./sidepanelState";

/** Panel-only exam texts: the Settings button that opens the entry form, and the score line label. */
const EXAM_ENTRY_OPEN = "Enter exam result";
const EXAM_SCORE_LABEL = "Score:";

/** Device label the connection page shows: the panel keeps no per-device name, so it names the browser. */
const CONNECTION_DEVICE_LABEL = "This browser";

/** Source line of the jokes page: the jokes come from the core server. */
const JOKE_SOURCE_LABEL = "Core server";

/**
 * A store-backed settings page (connection, sites, jokes, appearance) or the sign-out confirm; null when
 * the open page is not one of them, so the caller falls through to the home.
 */
function settingsSubpage(state: PanelState, settings: SettingsView, handlers: SettingsPageHandlers): HTMLElement | null {
  const onBack = () => handlers.onBack();
  switch (state.settingsPage) {
    case "connection": {
      if (state.signOutConfirm != null) {
        return renderSignOutConfirm(
          { unsynced: state.queue?.length ?? 0, failed: state.signOutConfirm.failed },
          { onConfirm: () => handlers.onSignOutConfirm(), onCancel: () => handlers.onSignOutCancel() },
        );
      }
      const view = renderSettingsConnection(
        { baseUrl: state.session?.baseUrl ?? "", deviceLabel: CONNECTION_DEVICE_LABEL, serverUp: state.link?.serverUp !== false },
        { onSignOut: () => handlers.onSignOutOpen(), onChangeServer: () => handlers.onChangeServer(), onDisconnect: () => handlers.onDisconnect(), onBack },
      );
      // Notices and errors (e.g. a refused Disconnect) show on the page that holds the button.
      if (state.status.kind === "notice" || state.status.kind === "error") {
        view.append(el("p", statusText(state.status), "status"));
      }
      return view;
    }
    case "sites":
      return renderSettingsSites({ sites: settings.sites, error: state.sitesError ?? null }, { onRemove: (site) => void handlers.onRemoveSite(site), onAdd: () => void handlers.onAddSite(), onBack });
    case "jokes":
      return renderSettingsJokes(
        { enabled: settings.jokesEnabled, intervalHours: settings.jokeIntervalHours, source: JOKE_SOURCE_LABEL },
        {
          onToggle: (enabled) => void handlers.onToggleJokes(enabled),
          onInterval: (hours) => void handlers.onJokeInterval(hours),
          onBack,
        },
      );
    case "appearance":
      return renderSettingsAppearance({ theme: settings.theme }, { onTheme: (theme) => void handlers.onTheme(theme), onBack });
    default:
      return null;
  }
}

/** Settings tab: the ignored list or cloud key page when open, else the settings home then the local model section. */
export function renderSettingsView(state: PanelState, handlers: PanelHandlers): HTMLElement {
  const tab = el("div", undefined, "settings-tab");
  if (state.settingsPage === "ignored" && handlers.ignoredList !== undefined) {
    tab.append(routeScreen("ignored-list", { rows: state.ignored ?? [] }, handlers.ignoredList));
    return tab;
  }
  if (state.settingsPage === "cloudKey" && handlers.cloudKey !== undefined) {
    tab.append(renderCloudKeySettings(state.cloudKey, handlers.cloudKey));
    return tab;
  }
  if (state.settings !== undefined && handlers.settingsPages !== undefined) {
    const subpage = settingsSubpage(state, state.settings, handlers.settingsPages);
    if (subpage !== null) {
      tab.append(subpage);
      return tab;
    }
  }
  if (state.examScreen?.kind === "entry" && handlers.examEntry !== undefined) {
    tab.append(routeScreen("exam-result-entry", { failed: state.examScreen.failed }, handlers.examEntry));
    return tab;
  }
  if (state.examScreen?.kind === "result" && handlers.examResult !== undefined) {
    const { result, confirmFailed } = state.examScreen;
    tab.append(routeScreen("exam-result", { result, failed: confirmFailed === true }, handlers.examResult));
    if (result.score !== null) tab.append(el("p", `${EXAM_SCORE_LABEL} ${Math.round(result.score * 100)}%`, "exam-score"));
    return tab;
  }
  if (state.examScreen?.kind === "em-result" && handlers.examModeResult !== undefined) {
    tab.append(drawScreen("em-result", state.examScreen.result, handlers.examModeResult));
    return tab;
  }
  if (state.examScreen?.kind === "em-proposals" && handlers.examModeProposals !== undefined) {
    tab.append(drawScreen("em-proposals", state.examScreen.rows, handlers.examModeProposals));
    return tab;
  }
  const open = (page: SettingsPage) => {
    void handlers.onOpenSettingsPage?.(page);
  };
  tab.append(routeScreen("settings-home", undefined, { onOpen: open }));
  const onExamModeToggle = handlers.onExamModeToggle;
  if (onExamModeToggle !== undefined) {
    tab.append(renderExamModeSwitch({ on: state.examMode === true }, { onToggle: onExamModeToggle }));
  }
  // Exam mode errors (core unreachable, idle end) show here: the settings tab is where the switch lives.
  const status = state.status;
  if (status.kind === "notice" && (status.text === EXAM_MODE_TEXT.errorCore || status.text === EXAM_MODE_TEXT.errorIdle)) {
    tab.append(el("p", statusText(status), "status"));
  }
  tab.append(renderLocalModel(handlers));
  if (handlers.localModel !== undefined) tab.append(renderLocalModelSettings(state.localModel, handlers.localModel));
  const onOpenExamEntry = handlers.onOpenExamEntry;
  if (onOpenExamEntry !== undefined) tab.append(button(EXAM_ENTRY_OPEN, () => onOpenExamEntry(), "open-exam-entry"));
  return tab;
}
