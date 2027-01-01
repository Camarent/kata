import type { BridgeMessage } from "./bridge";
import { openPanel } from "./browser";
import { openFallbackPanel } from "./panelFallback";
import { type Backend, createBackend, createCoreAuth } from "./backgroundBackend";
import { wireBridgeRegistration } from "./bridgeRegister";
import { ExamModeFlag } from "./examMode";
import { failClosedFlag, gateBackend } from "./examModeGate";
import { TokenStore } from "./tokenStore";
import { handlePanelMessage, isPanelMessage } from "./backgroundPanel";
import { broadcastMarkDrop } from "./backgroundMarkDrop";
import type { ProgressDoc } from "./coreClient";
import type {
  ChromeLike,
  ExamPageTextMessage,
  ExamReadingMessage,
  PageMutatedMessage,
  PageReadyMessage,
  PanelReply,
} from "./messages";
import { webOriginOf } from "./webOrigin";
import { createPageTextLimiter, PAGE_TEXT_MAX_CHARS } from "./examModePageText";
import { createExamModeQueue, type ExamModeQueue, type ExamModeSend } from "./examModeQueue";
import type { ProgressBridge } from "./progressBridge";
import { type RelayLoop, startLocalRelay } from "./relayLoop";
import { type RelayAlarmsApi, wireKeepalivePort, wireRelayAlarm } from "./relayKeepalive";
import { wireReminderBackground } from "./reminderBackground";

export type { ChromeLike, PanelReply } from "./messages";
export type { Backend, ServerSignIn } from "./backgroundBackend";
export { createBackend } from "./backgroundBackend";

/**
 * Routes one content-bridge message to the progress service. Its reply is the document or
 * the short error text only; the session token never leaves this service.
 */
async function handleBridgeMessage(progress: ProgressBridge, message: BridgeMessage): Promise<PanelReply> {
  if (!Number.isInteger(message.courseId) || message.courseId < 1) throw new Error("bad course id");
  if (message.type === "bridge:load") return { ok: true, data: await progress.load(message.courseId) };
  if (typeof message.doc !== "object" || message.doc === null) throw new Error("bad progress document");
  return { ok: true, data: await progress.save(message.courseId, message.doc as ProgressDoc) };
}

/** True when `message` is the content script's report of a DOM change on a watched page. */
function isPageMutatedMessage(message: unknown): message is PageMutatedMessage {
  return typeof message === "object" && message !== null && (message as { type?: unknown }).type === "page:mutated";
}

/** True when `message` is a page's report that its top frame started, with the page address. */
function isPageReadyMessage(message: unknown): message is PageReadyMessage {
  if (typeof message !== "object" || message === null) return false;
  const m = message as { type?: unknown; url?: unknown };
  return m.type === "page:ready" && typeof m.url === "string";
}

/** True when `message` is the content script's report of one exam-mode question reading. */
function isExamReadingMessage(message: unknown): message is ExamReadingMessage {
  if (typeof message !== "object" || message === null) return false;
  const m = message as { type?: unknown; position?: unknown; question?: unknown; choices?: unknown; picked?: unknown };
  return (
    m.type === "examMode:reading" &&
    typeof m.position === "number" &&
    typeof m.question === "string" &&
    Array.isArray(m.choices) &&
    (m.picked === null || typeof m.picked === "number")
  );
}

/** True when `message` is the content script's page text for the model fallback, within the size cap. */
function isExamPageTextMessage(message: unknown): message is ExamPageTextMessage {
  if (typeof message !== "object" || message === null) return false;
  const m = message as { type?: unknown; text?: unknown };
  return m.type === "examMode:pageText" && typeof m.text === "string" && m.text.length <= PAGE_TEXT_MAX_CHARS;
}

/** The exam flag the readings belong to, and the clock the idle timeout is read against (injected for tests). */
interface ExamReadingSource {
  flag: ExamModeFlag;
  now?: () => number;
}

/**
 * Builds the queue that posts exam readings to the core. Each reading goes to the session the flag
 * holds when it is sent. A 'sent' outcome touches the idle clock; an 'ended' outcome clears the flag.
 */
function createReadingQueue(backend: Backend, source: ExamReadingSource, now: () => number): ExamModeQueue {
  const { flag } = source;
  const send: ExamModeSend = async (signal) => {
    const session = flag.current();
    // No session to post to: throw, so the reading is dropped and the flag is left alone.
    if (session === null) throw new Error("no exam session");
    return backend.examModeSignal(Number(session.sessionId), signal);
  };
  return createExamModeQueue(send, (report) => {
    if (report.outcome === "ended") {
      flag.clear().catch((err: unknown) => console.error(err));
    } else if (report.outcome === "sent" && !flag.expired(now())) {
      flag.touch(now()).catch((err: unknown) => console.error(err));
    }
  });
}

/**
 * Opens the side panel in windowId after a float-card click. Firefox rejects `sidebarAction.open()`
 * unless the call runs inside a user input handler, and a content-script message is never one, so on
 * that failure the fallback panel tab of the window shows the panel instead. The error is logged,
 * never swallowed. sourceTabId is the page the card was clicked on.
 * The fallback tab is opened or focused only when the sender tab is the active tab (senderTabActive
 * === true; a missing flag counts as inactive). A page script can send the card click without a user
 * gesture, so a hidden tab must not switch the visible tab; the inactive case is logged and dropped.
 */
function openPanelFromCard(api: ChromeLike, windowId: number, sourceTabId: number | null, senderTabActive: boolean | undefined): void {
  openPanel(api, windowId).catch((err: unknown) => {
    console.error(err);
    if (senderTabActive !== true) {
      console.error("card:openPanel: sender tab is not active, fallback panel tab not opened");
      return;
    }
    openFallbackPanel(api, windowId, sourceTabId).catch((fallbackErr: unknown) => console.error(fallbackErr));
  });
}

/** True when `message` is one of the content-bridge message shapes. */
function isBridgeMessage(message: unknown): message is BridgeMessage {
  if (typeof message !== "object" || message === null) return false;
  const type = (message as { type?: unknown }).type;
  return type === "bridge:load" || type === "bridge:save";
}

/**
 * Registers the background listeners: the toolbar button opens the side panel and
 * flushes the offline mark queue; panel messages go to the backend; bridge messages
 * from the course pages go to the progress service.
 */
export function wireBackground(api: ChromeLike, backend: Backend, exam?: ExamReadingSource): void {
  const now = exam?.now ?? Date.now;
  const readings = exam ? createReadingQueue(backend, exam, now) : undefined;
  const pageTextLimiter = createPageTextLimiter(now);
  api.action.onClicked.addListener((tab) => {
    if (tab.windowId === undefined) return;
    openPanel(api, tab.windowId).catch((err: unknown) => console.error(err));
    // A failed flush stays queued; the next panel open retries it.
    backend.flush().catch(() => undefined);
  });

  api.tabs.onUpdated.addListener((tabId, changes, tab) => {
    if (changes.url !== undefined) backend.tabNavigated(tabId, changes.url);
    // A finished load of a listed site starts its scan; the backend decides whether the page is scanned.
    if (changes.status === "complete" && tab?.url !== undefined) {
      backend.autoScanPage(tabId, tab.url).catch((err: unknown) => console.error(err));
    }
  });

  api.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (isPageMutatedMessage(message)) {
      const tabId = (sender as { tab?: { id?: number } }).tab?.id;
      if (tabId !== undefined) backend.pageMutated(tabId);
      return false;
    }
    if (isPageReadyMessage(message)) {
      // Only a content script of a tab speaks for its page, and only a web address is restored.
      const tabId = (sender as { tab?: { id?: number } }).tab?.id;
      if (tabId !== undefined && webOriginOf(message.url) !== null) {
        backend.pageReady(tabId, message.url).catch((err: unknown) => console.error(err));
      }
      return false;
    }
    if (isExamReadingMessage(message)) {
      // Fire and forget: no reply. A reading arriving with exam mode off or without a session is dropped.
      if (exam && readings && exam.flag.isOn(now()) && exam.flag.current() !== null) {
        readings.enqueue({ position: message.position, question: message.question, choices: message.choices, picked: message.picked });
      }
      return false;
    }
    if (isExamPageTextMessage(message)) {
      // Fire and forget, one send per page url per interval. Posted only with exam mode on and a session;
      // the text is never stored or logged here. A refused send (503, 413, 409) is not retried.
      const url = (sender as { tab?: { url?: string } }).tab?.url;
      const session = exam?.flag.current() ?? null;
      if (exam && url !== undefined && exam.flag.isOn(now()) && session !== null && pageTextLimiter.allow(url)) {
        backend.examModePage(Number(session.sessionId), message.text).catch((err: unknown) => console.error(err));
      }
      return false;
    }
    if ((message as { type?: unknown } | null)?.type === "card:openPanel") {
      const senderTab = (sender as { tab?: { id?: number; windowId?: number; active?: boolean } }).tab;
      const windowId = senderTab?.windowId;
      const senderTabId = senderTab?.id ?? null;
      if (windowId === undefined) console.error("card:openPanel: message has no sender tab window");
      else openPanelFromCard(api, windowId, senderTabId, senderTab?.active);
      return false;
    }
    const route = isPanelMessage(message)
      ? handlePanelMessage(backend, message).then((reply) => {
          // After the reply: the open tabs drop or allow the concept's marks. Fire and forget.
          broadcastMarkDrop(api.tabs, message, reply).catch((err: unknown) => console.error(err));
          return reply;
        })
      : isBridgeMessage(message)
        ? handleBridgeMessage(backend.progress, message)
        : undefined;
    if (route === undefined) return false;
    route.then(
      (reply) => sendResponse(reply),
      (err: unknown) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
    );
    return true;
  });
}

/**
 * One relay alarm tick: restarts the relay loop if idle and sends the queued marks, so they go out
 * while the panel is closed. A failed flush stays queued and is logged.
 */
export function relayAlarmTick(startRelayIfIdle: () => void, flush: () => Promise<unknown>): void {
  startRelayIfIdle();
  flush().catch((err: unknown) => console.error(err));
}

/** Wires the relay alarm so each tick runs relayAlarmTick: restarts the relay and sends queued marks. */
export function wireRelayAlarmFlush(
  alarms: RelayAlarmsApi,
  startRelayIfIdle: () => void,
  flush: () => Promise<unknown>,
): void {
  wireRelayAlarm(alarms, () => relayAlarmTick(startRelayIfIdle, flush));
}

// The entry's backend and relay loop; undefined until the entry runs. Read through the getters below.
let entryBackend: Backend | undefined;
let entryRelay: RelayLoop | undefined;

/** The backend the service worker entry built (before the exam gate); undefined until the entry runs. */
export function backgroundBackend(): Backend | undefined {
  return entryBackend;
}

// Service worker entry: runs only where the extension runtime exists (not under tests).
if (typeof chrome !== "undefined" && chrome.action) {
  // The flag is read once here; the gate checks its cache on every call, so it stays in step with storage.
  // Listeners must register at once (a woken worker loses events otherwise), so the gate stays closed until the load ends.
  const rawFlag = new ExamModeFlag(chrome.storage.local, chrome.storage.onChanged);
  const examFlag = failClosedFlag(rawFlag);
  examFlag.load().catch((err: unknown) => console.error(err));
  // One core auth for the popup backend and the relay: one OIDC session, one refresh at a time.
  const coreAuth = createCoreAuth(chrome, chrome.storage.local);
  const backend = createBackend(chrome, chrome.storage.local, undefined, coreAuth);
  entryBackend = backend;
  wireBackground(chrome, gateBackend(backend, examFlag), {
    flag: rawFlag,
  });
  wireBridgeRegistration(chrome.runtime, chrome.scripting, chrome.permissions, new TokenStore(chrome.storage.local));
  wireKeepalivePort(chrome.runtime);
  // The relay loop runs while signed in. It ends at sign-out; a storage change (sign-in) starts it again when it has ended.
  const startRelayIfIdle = (): void => {
    if (entryRelay === undefined || !entryRelay.isRunning()) {
      const permissions = {
        request: (request: { origins: string[] }) => chrome.permissions.request(request),
        contains: (request: { origins: string[] }) => chrome.permissions.contains(request),
      };
      entryRelay = startLocalRelay(chrome.storage.local, coreAuth, permissions);
    }
  };
  startRelayIfIdle();
  chrome.storage.onChanged.addListener(startRelayIfIdle);
  // The alarm restarts the loop when Chrome suspended the worker and ended it.
  wireRelayAlarmFlush(chrome.alarms, startRelayIfIdle, () => backend.flush());
  // The daily reminder: one alarm, armed again after each fire and each settings change.
  wireReminderBackground(
    {
      alarms: chrome.alarms,
      storage: chrome.storage.local,
      storageChanges: chrome.storage.onChanged,
      // A getter: the permission is optional and may be granted after the worker starts.
      get notifications() {
        return chrome.notifications;
      },
      permissions: chrome.permissions,
      runtime: chrome.runtime,
      tabs: chrome.tabs,
      isExamOn: () => examFlag.isOn(),
    },
    () => Date.now(),
  );
}
