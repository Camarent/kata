import { isScanProgressMessage, type ChromeLike, type PanelMessage, type PanelReply, type SessionArea } from "./messages";
import type { UserTabApi } from "./panelFallback";
import { applyScanProgress, refreshScanUsage } from "./sidepanelScan";
import { loadPaceDismissedAt } from "./sidepanelToday";
import { loadReminderSettings } from "./reminder";
import { LAST_SCAN_USE_STORAGE_KEY } from "./scanUsage";
import { loadMonthUse } from "./monthUse";
import { MODEL_PRICES_KEY, MONTH_LIMIT_KEY } from "./prices";
import { renderPanel } from "./sidepanel";
import type { PanelState } from "./sidepanelState";
import { OIDC_KEY, TokenStore, type StorageArea } from "./tokenStore";
import { EXAM_MODE_KEY, type StorageChangeSource } from "./examMode";
import { examModeWiring } from "./sidepanelExamMode";
import { originPattern } from "./sidepanelSignIn";
import { buildPanelHandlers, clearPanelSession, clearStoredSessionRecords } from "./sidepanelHandlers";
import { panelSend } from "./panelSend";
import { loadPanelCourses, loadPanelLists } from "./sidepanelCourse";
import { coursePoll } from "./coursePoll";
import { ENGINE_MISSING_STORAGE_KEY, loadEngineMissing, loadModelFallback } from "./engineStatus";
import { answeredByStorageKey, loadAnsweredByLevels } from "./answeredBy";
import { CLOUD_LEVELS, loadCloudSetups } from "./cloudSetups";
import { hasSavedLocalModel, loadLocalModelSettings } from "./localModel";
import { loadFirstRun } from "./firstRun";
import { localModelHandlers } from "./sidepanelLocalModel";
import { linkProbe } from "./sidepanelLink";
import { cloudSetupsHandlers } from "./sidepanelCloudSetups";
import { requestActiveSite, settingsPageHandlers } from "./sidepanelSettings";
import { SETTINGS_KEYS, SettingsStore, type Theme } from "./settingsStore";
import type { AddonModelUsage } from "./coreClientUsage";
import type { ConceptAlias } from "./coreClientTypes";
import type { BearerSource } from "./coreClient";
import { PANEL_CSS } from "./ui/panelCss";
import { loadWebAwesome, WEB_AWESOME_DIR } from "./ui/jsx/webAwesome";
import { type KeepalivePort, startPanelKeepalive } from "./relayKeepalive";

export { localDateIso } from "./sidepanelExamMode";

/** Web Awesome theme import, first in the panel stylesheet so TOKENS_CSS overrides it. Path from build.mjs. */
const WEB_AWESOME_THEME_IMPORT = `@import url("${WEB_AWESOME_DIR}/styles/themes/default.css");\n`;

/** Origin permission request or removal: the host pattern `<origin>/*`. */
export interface OriginsRequest {
  origins: string[];
}

/** Optional permission request by name: the daily reminder asks for `notifications` only. */
export interface NamedPermissionsRequest {
  permissions: ["notifications"];
}

/** The part of `chrome` the side panel page uses; tests pass a fake with these members. */
export interface PanelChromeLike {
  runtime: {
    sendMessage(message: PanelMessage): Promise<PanelReply>;
    /** Background-to-page messages (`scan:progress`); absent in tests that never scan. */
    onMessage?: { addListener(listener: (message: unknown) => void): void };
    /** chrome.runtime.getURL: the panel page URL, which userTab compares with the active tab. */
    getURL?(path: string): string;
    /** Opens the keepalive port that holds the service worker awake while the panel is open; absent in tests that never keep it. */
    connect?(info: { name: string }): KeepalivePort;
  };
  /** The session area holds the fallback panel records (panelFallback); absent in tests, then memory is used. */
  storage: { local: StorageArea; onChanged?: StorageChangeSource; session?: SessionArea };
  permissions: {
    request(request: OriginsRequest | NamedPermissionsRequest): Promise<boolean>;
    contains(request: OriginsRequest): Promise<boolean>;
    remove(request: OriginsRequest): Promise<boolean>;
    onRemoved: { addListener(listener: (removed: { origins?: string[] }) => void): void };
  };
  /** Fetch for the server link probe; absent in tests that never probe, so the panel then shows no link state. */
  fetchFn?: typeof fetch;
  /** Reads the page the user means for the add-site grant (userTab); sendMessage reads a page whose address is hidden, absent in tests that never add a site. */
  tabs: UserTabApi["tabs"] & { sendMessage?: ChromeLike["tabs"]["sendMessage"] };
}

/**
 * Sets the theme attribute on the page root (the html element `:root`), which the dark token sets in
 * TOKENS_CSS match. `system` leaves the colours to the browser's prefers-color-scheme.
 */
function applyPanelTheme(root: HTMLElement, theme: Theme): void {
  root.ownerDocument.documentElement.setAttribute("data-theme", theme);
}

/**
 * Mounts the side panel into root: loads the stored session, draws it, and sends
 * each user action to the background script as a panel message. The handlers live in sidepanelHandlers.ts.
 */
export async function bootPanel(root: HTMLElement, api: PanelChromeLike): Promise<void> {
  const tokens = new TokenStore(api.storage.local);
  const stored = await tokens.loadSession();
  // No OIDC tokens stored: signed out, so the first-run sign-in form is shown.
  const signedIn = stored !== null && (await tokens.loadOidcTokens()) !== null;
  // The first-run model step: a cloud model setup or a saved local model counts.
  const modelReady = (await loadCloudSetups(api.storage.local)).setups.length > 0 || (await hasSavedLocalModel(api.storage.local));
  const state: PanelState = {
    firstRun: await loadFirstRun(api.storage.local),
    modelReady,
    session: signedIn ? stored : null,
    status: { kind: "idle" },
    review: null,
    tab: "scan",
    courses: [],
    storedEngineMissing: await loadEngineMissing(api.storage.local),
    answeredBy: await loadAnsweredByLevels(api.storage.local),
    paceDismissedAt: await loadPaceDismissedAt(api.storage.local),
    reminder: await loadReminderSettings(api.storage.local),
    localModel: {
      settings: await loadLocalModelSettings(api.storage.local),
      probe: null,
      fallback: await loadModelFallback(api.storage.local),
    },
  };
  const settings = new SettingsStore(api.storage.local);
  applyPanelTheme(root, await settings.theme());
  state.focusEnds = await settings.focusEnds();
  const draw = (): void => renderPanel(root, state, handlers);
  const send = <T>(message: PanelMessage): Promise<T> => panelSend<T>(api, message);
  // The header month use re-reads the month rows, the prices and the limit. Exam mode shows none and asks nothing.
  const loadMonth = async (): Promise<void> => {
    state.monthUse = state.examMode === true ? null : await loadMonthUse(api.storage.local, () => send<AddonModelUsage[]>({ type: "panel:monthUsage" }));
    draw();
  };
  const examMode = examModeWiring({
    state,
    send,
    sendMessage: (message) => api.runtime.sendMessage(message),
    listConceptAliases: (conceptId) => send<ConceptAlias[]>({ type: "panel:listConceptAliases", conceptId }),
    draw,
  });
  if (state.session !== null) {
    await loadPanelCourses(api, state);
    await loadPanelLists(api, state);
    await examMode.loadExamMode();
  }

  const localModel = localModelHandlers({ area: api.storage.local, fetchFn: fetch, permissions: api.permissions, state, draw });
  const cloudKey = cloudSetupsHandlers({
    area: api.storage.local,
    fetchFn: fetch,
    permissions: api.permissions,
    state,
    draw,
    loadUsage: () => send<AddonModelUsage[]>({ type: "panel:cloudUsage" }),
    newId: () => globalThis.crypto.randomUUID(),
  });
  // The sign-out confirm calls the panel's onDisconnect, built next; it runs only on a click, after the build.
  const settingsPages = settingsPageHandlers({
    area: api.storage.local,
    state,
    draw,
    disconnect: () => handlers.onDisconnect(),
    changeServer: () => handlers.onChangeServer(),
    requestCurrentSite: () => requestActiveSite(api),
    addCurrentSite: (origin) => send<void>({ type: "panel:addCurrentSite", origin }),
  });
  // Courses queued or running reload by themselves until none is in progress; the poll ends on pagehide below.
  const courseRefresh = coursePoll({ state, reload: () => loadPanelCourses(api, state), draw });
  const link = api.fetchFn === undefined ? undefined : linkProbe({ state, area: api.storage.local, draw, fetchFn: api.fetchFn, flush: () => send<unknown>({ type: "panel:flush" }) });
  // The panel's direct core calls send the stored OIDC access token; the background worker owns the refresh, so a 401 re-reads the store.
  const bearer: BearerSource = {
    accessToken: async () => (await tokens.loadOidcTokens())?.accessToken ?? null,
    refresh: async () => (await tokens.loadOidcTokens())?.accessToken ?? null,
  };
  const handlers = buildPanelHandlers({ api, state, tokens, bearer, draw, send, examMode, localModel, cloudKey, settingsPages, startCoursePoll: () => courseRefresh.start(), ...(link === undefined ? {} : { onRetry: link.run }) });
  // The first month read runs after handlers exist: its draw renders them.
  if (state.session !== null) await loadMonth();

  // Chunk progress of a running scan updates the strip on the Scan tab as each event arrives; after each
  // done chunk the stored page rows reload through the scan handlers' coalescing loader.
  api.runtime.onMessage?.addListener((message) => {
    if (!isScanProgressMessage(message)) return;
    applyScanProgress(state, message);
    void handlers.onScanProgress?.(message);
    draw();
  });

  // Exam mode changed in another tab or the background: re-read it so the switch follows.
  api.storage.onChanged?.addListener((changes) => {
    if (changes[EXAM_MODE_KEY] === undefined) return;
    void examMode.loadExamMode(examMode.endInFlight()).then(loadMonth);
  });

  // A price or the monthly limit changed (on the settings page or in another tab): re-read the header month use.
  api.storage.onChanged?.addListener((changes) => {
    if (changes[MODEL_PRICES_KEY] === undefined && changes[MONTH_LIMIT_KEY] === undefined) return;
    void loadMonth();
  });

  // The engine note changed (a call finished or the note was cleared): re-read it so the Scan tab line follows.
  api.storage.onChanged?.addListener((changes) => {
    if (changes[ENGINE_MISSING_STORAGE_KEY] === undefined) return;
    void loadEngineMissing(api.storage.local).then((missing) => {
      state.storedEngineMissing = missing;
      draw();
    });
  });

  // The last scan's record changed (a scan or rescan ended, here or in the background): re-read the Scan tab line.
  api.storage.onChanged?.addListener((changes) => {
    if (changes[LAST_SCAN_USE_STORAGE_KEY] === undefined) return;
    void refreshScanUsage(api, api.storage.local, state, draw);
    void loadMonth();
  });

  // A cloud level's answered-by record changed: re-read both levels so the Scan tab lines follow.
  api.storage.onChanged?.addListener((changes) => {
    if (!CLOUD_LEVELS.some((level) => changes[answeredByStorageKey(level)] !== undefined)) return;
    void loadAnsweredByLevels(api.storage.local).then((levels) => {
      state.answeredBy = levels;
      draw();
    });
  });

  // The theme was chosen here or in another context: apply it now, without a reload.
  api.storage.onChanged?.addListener((changes) => {
    if (changes[SETTINGS_KEYS.theme] === undefined) return;
    void settings.theme().then((theme) => applyPanelTheme(root, theme));
  });

  // Focus mode was turned on or off here, on the card or in another tab: re-read it so the header button follows.
  api.storage.onChanged?.addListener((changes) => {
    if (changes[SETTINGS_KEYS.focusEndsAt] === undefined) return;
    void settings.focusEnds().then((endsAt) => {
      state.focusEnds = endsAt;
      draw();
    });
  });

  // The tokens were removed (refresh refused, or a failed sign-in cleared them): the open panel
  // must not keep showing the signed-in tabs, so it falls back to the sign-in form.
  api.storage.onChanged?.addListener((changes) => {
    const change = changes[OIDC_KEY];
    if (change === undefined || change.newValue !== undefined) return;
    // A failed sign-in clears the tokens after the owner typed a URL: keep it for the form prefill.
    const typedUrl = state.pendingUrl;
    clearPanelSession(state);
    void clearStoredSessionRecords(api.storage.local);
    state.pendingUrl = typedUrl;
    draw();
  });

  // The origin permission was removed (here or in the browser UI): fall back to first-run.
  api.permissions.onRemoved.addListener((removed) => {
    const pattern = originPattern(state.session);
    if (pattern === null || !removed.origins?.includes(pattern)) return;
    clearPanelSession(state);
    void clearStoredSessionRecords(api.storage.local);
    draw();
  });

  draw();
  // The active page's stored concepts show on open; no scan job is queued for them.
  void handlers.loadStoredGraph?.();
  // The merge undo rows of the Scan tab load on open too, so a row survives a reopen.
  void handlers.loadMatchQuestions?.();
  // The probe runs while the panel is open; closing the page ends its timer.
  if (link !== undefined) {
    link.start();
    root.ownerDocument.defaultView?.addEventListener("pagehide", () => link.stop());
  }
  courseRefresh.start();
  root.ownerDocument.defaultView?.addEventListener("pagehide", () => courseRefresh.stop());
  // The keepalive port runs while the panel is open; closing the page stops its ping and disconnects.
  const connect = api.runtime.connect?.bind(api.runtime);
  const view = root.ownerDocument.defaultView;
  if (connect !== undefined && view !== null) {
    const stopKeepalive = startPanelKeepalive({ connect }, view);
    view.addEventListener("pagehide", () => stopKeepalive());
  }
}

/**
 * Injects the panel stylesheet into `doc`: the Web Awesome theme import, then panelCss.ts (the same
 * tokens the card stylesheet uses).
 */
export function mountPanelStyle(doc: Document): HTMLStyleElement {
  const style = doc.createElement("style");
  style.textContent = WEB_AWESOME_THEME_IMPORT + PANEL_CSS;
  doc.head.append(style);
  return style;
}

// Side panel page entry: runs only where the extension runtime exists (not under tests).
if (typeof chrome !== "undefined" && chrome.runtime) {
  const root = document.getElementById("panel");
  if (root) {
    loadWebAwesome((path) => chrome.runtime.getURL(path));
    mountPanelStyle(document);
    void bootPanel(root, {
      runtime: {
        sendMessage: (message) => chrome.runtime.sendMessage<PanelMessage, PanelReply>(message),
        onMessage: chrome.runtime.onMessage,
        getURL: (path) => chrome.runtime.getURL(path),
      },
      storage: { local: chrome.storage.local, onChanged: chrome.storage.onChanged, session: chrome.storage.session },
      permissions: {
        request: (request) => chrome.permissions.request(request),
        contains: (request) => chrome.permissions.contains(request),
        remove: (request) => chrome.permissions.remove(request),
        onRemoved: chrome.permissions.onRemoved,
      },
      tabs: {
        query: (query) => chrome.tabs.query(query),
        get: (tabId) => chrome.tabs.get(tabId),
        sendMessage: (tabId, message) => chrome.tabs.sendMessage(tabId, message),
      },
      fetchFn: (input, init) => fetch(input, init),
    });
  }
}
