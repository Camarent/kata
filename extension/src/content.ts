import { clearHighlights, followLastAction } from "./highlight";
import { createPageMarks, type PageMarks } from "./pageMarks";
import { redraw } from "./pageMarksRedraw";
import { OWN_ELEMENT_ATTR, scanBlocks } from "./scanner";
import type { StorageArea } from "./tokenStore";
import { mountCardHost, type CardHost, type CardRuntime, type PageInfo, type PageState } from "./cardHost";
import { markActed } from "./reminder";
import { assistantApi, calibrationApi, dailyApi } from "./cardRequests";
import { attachImageMenus, createOverlayHost, type OverlayHost } from "./overlayHost";
import type { ScanStatus } from "./ui/card/cardScan";
import { mountPin, type Pin, type ScanState } from "./ui/card/pin";
import { PinPositionStore } from "./ui/card/pinPosition";
import type { ContentMessage, ExamReadingMessage, RuntimeLike, ScanResponse } from "./messages";
import { pageRefusal } from "./pageCheck";
import { ExamModeFlag, type StorageChangeSource } from "./examMode";
import { contentGate, failClosedFlag } from "./examModeGate";
import { DEFAULT_RULES, readExamQuestions, type ExamQuestion } from "./examModeReader";
import { EXAM_RULES_KEY, parseRules, type ExamRule } from "./examModeRules";
import { createPageTextLimiter, pageTextOf } from "./examModePageText";
import { hideExamUnreadable, showExamUnreadable } from "./ui/overlay/examModeUnreadable";
import { createLastActionStore, type LastActionStore, undoMessages } from "./ui/undo";
import { TEXT_FOCUS_CONFIRM } from "./ui/strings";
import { SETTINGS_KEYS, SettingsStore, storedJokeSchedule } from "./settingsStore";

export type { ContentMessage, PageMutatedMessage, RuntimeLike, ScanResponse } from "./messages";

/** Page features the exam-mode gate may switch off. `contentGate` from examModeGate.ts satisfies it. */
export interface ContentGate {
  highlightAllowed(): boolean;
  overlayAllowed(): boolean;
  jokeAllowed(): boolean;
  quizPinAllowed(): boolean;
}

/** Every page feature allowed: the gate used when no exam-mode flag is wired. */
const OPEN_GATE: ContentGate = {
  highlightAllowed: () => true,
  overlayAllowed: () => true,
  jokeAllowed: () => true,
  quizPinAllowed: () => true,
};

/** A page observer of this content script and the batch handler it feeds. */
interface PageWatcher {
  observer: MutationObserver;
  deliver: (records: MutationRecord[]) => void;
}

/** Every page observer now running; kata's own writes are dropped from each of them. */
const pageWatchers = new Set<PageWatcher>();

/**
 * Runs a write of kata's own markup (word spans, classes, overlay) so its mutation records never
 * reach the page watchers. Records already pending before the write are delivered first, as page changes.
 */
export function ownWrite(write: () => void): void {
  for (const watcher of pageWatchers) {
    const pending = watcher.observer.takeRecords();
    if (pending.length > 0) watcher.deliver(pending);
  }
  try {
    write();
  } finally {
    for (const watcher of pageWatchers) watcher.observer.takeRecords();
  }
}

/** True when the node is kata's own element or lies inside one. */
function inOwnElement(node: Node): boolean {
  const el = node instanceof Element ? node : node.parentElement;
  return el !== null && el.closest(`[${OWN_ELEMENT_ATTR}]`) !== null;
}

/** True when the record is kata's own markup: its target is, or every node it adds or removes is. */
function isOwnRecord(record: MutationRecord): boolean {
  if (inOwnElement(record.target)) return true;
  const changed = [...record.addedNodes, ...record.removedNodes];
  return changed.length > 0 && changed.every(inOwnElement);
}

/**
 * Starts a mutation observer on the page body; `onChange` runs on each batch of changes. Changes
 * inside `ignore` (the extension's own UI) and inside kata's own elements (OWN_ELEMENT_ATTR) do not
 * count. Returns the stop function.
 */
function watchPage(doc: Document, onChange: () => void, ignore?: Node): () => void {
  const deliver = (records: MutationRecord[]): void => {
    if (records.every((record) => isOwnRecord(record) || (ignore?.contains(record.target) ?? false))) return;
    onChange();
  };
  const observer = new MutationObserver(deliver);
  const watcher: PageWatcher = { observer, deliver };
  pageWatchers.add(watcher);
  observer.observe(doc.body, { subtree: true, childList: true, characterData: true });
  return () => {
    observer.disconnect();
    pageWatchers.delete(watcher);
  };
}

/** Quiet time after the last page change before the question is read again, in milliseconds. */
const EXAM_READ_DEBOUNCE_MS = 400;

/** What the question watch asks of the exam flag: whether it is on, and the session id it belongs to. */
export interface ExamWatchFlag {
  isOn(): boolean;
  sessionId(): string | null;
}

/** Rules from the value stored under EXAM_RULES_KEY; the bundled default when none are stored or none pass the checks. */
export function rulesFromStorage(value: unknown): ExamRule[] {
  const rules = parseRules({ rules: value });
  return rules.length > 0 ? rules : DEFAULT_RULES;
}

/**
 * Watches `doc` for question changes while exam mode is on and reports every question `read` finds
 * through `send`, which must not block. A question's position is its 1-based index in the list `read`
 * returns, so it holds across reads. A reading is re-sent only when it differs from the one last sent
 * for its position in this session. A page with no readable question shows the notice and sends nothing.
 * Returns the stop function.
 */
export function watchExamQuestion(
  doc: Document,
  flag: ExamWatchFlag,
  send: (message: ExamReadingMessage) => void,
  read: (doc: Document) => ExamQuestion[] = (page) => readExamQuestions(page, DEFAULT_RULES),
  sendPage: (text: string) => void = () => undefined,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let session: string | null = null;
  let sentKeys = new Map<number, string>();
  // Checked before the page text is built: a page that stays unreadable does not walk its body on every change.
  const pageTextLimit = createPageTextLimiter(Date.now);

  const readNow = (): void => {
    if (!flag.isOn()) {
      hideExamUnreadable(doc);
      return;
    }
    const id = flag.sessionId();
    if (id !== session) {
      session = id;
      sentKeys = new Map();
    }
    const readable = read(doc).flatMap((reading, index) =>
      reading.kind === "read" ? [{ position: index + 1, reading }] : [],
    );
    if (readable.length === 0) {
      showExamUnreadable(doc);
      // No rule read the page: its visible text goes to the model fallback, at most once per interval per url.
      if (pageTextLimit.allow(doc.URL)) sendPage(pageTextOf(doc));
      return;
    }
    hideExamUnreadable(doc);
    for (const { position, reading } of readable) {
      const key = JSON.stringify([reading.question, reading.choices, reading.picked]);
      if (sentKeys.get(position) === key) continue;
      sentKeys.set(position, key);
      const picked = reading.picked === null ? null : reading.choices.indexOf(reading.picked);
      send({ type: "examMode:reading", position, question: reading.question, choices: reading.choices, picked });
    }
  };
  const schedule = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      readNow();
    }, EXAM_READ_DEBOUNCE_MS);
  };
  const observer = new MutationObserver(schedule);
  observer.observe(doc.body, { subtree: true, childList: true, characterData: true });
  doc.addEventListener("change", schedule, true);
  return () => {
    observer.disconnect();
    doc.removeEventListener("change", schedule, true);
    clearTimeout(timer);
  };
}

/** Status of the page load from the navigation timing entry; undefined when the browser reports none. */
function navigationTiming(): { readonly responseStatus?: number } | undefined {
  for (const entry of performance.getEntriesByType("navigation")) {
    if ("responseStatus" in entry && typeof entry.responseStatus === "number") {
      return { responseStatus: entry.responseStatus };
    }
  }
  return undefined;
}

/** Answers one content message against `doc`; unknown messages get no answer. */
export function handleContentMessage(
  message: ContentMessage,
  doc: Document,
  overlay?: OverlayHost,
  gate: ContentGate = OPEN_GATE,
  marks: PageMarks = createPageMarks(),
): ScanResponse | undefined {
  switch (message.type) {
    case "scan": {
      const blocks = scanBlocks(doc).map((block) => ({
        id: block.id,
        text: block.text,
        ...(block.heading === undefined ? {} : { heading: block.heading }),
      }));
      const refusal = pageRefusal(
        { url: doc.URL, contentType: doc.contentType },
        navigationTiming(),
        blocks.map((block) => block.text),
      );
      // An explicit scan from the card lifts only the near_empty refusal: the user asked for this page.
      const scanRefusal = message.explicit === true && refusal === "near_empty" ? undefined : refusal;
      return {
        url: doc.URL,
        title: doc.title,
        blocks,
        ...(scanRefusal === undefined ? {} : { refusal: scanRefusal }),
      };
    }
    case "highlight":
      // Exam mode on: no highlight marks and no overlay on the page.
      if (!gate.highlightAllowed()) return undefined;
      marks.set(message.results);
      ownWrite(() => redraw(doc, marks, gate, overlay));
      return undefined;
    case "clear":
      marks.clear();
      ownWrite(() => {
        overlay?.clear();
        clearHighlights(doc);
      });
      return undefined;
    case "mark:drop":
    case "mark:allow":
      // The kept results stay; only the drawn marks change. Exam mode on: nothing is drawn, so nothing changes.
      if (message.type === "mark:drop") marks.drop(message.conceptId);
      else marks.allow(message.conceptId);
      // A tab with no results has nothing drawn: drawing would only add the highlight styles.
      if (!gate.highlightAllowed() || marks.current().length === 0) return undefined;
      ownWrite(() => {
        overlay?.clear();
        clearHighlights(doc);
        redraw(doc, marks, gate, overlay);
      });
      return undefined;
    case "watch":
    case "unwatch":
      // Handled by registerContentScript, which owns the observer.
      return undefined;
  }
}

/** True when `message` has one of the content message shapes. */
function isContentMessage(message: unknown): message is ContentMessage {
  if (typeof message !== "object" || message === null) return false;
  const type = (message as { type?: unknown }).type;
  return (
    type === "scan" ||
    type === "highlight" ||
    type === "clear" ||
    type === "watch" ||
    type === "unwatch" ||
    type === "mark:drop" ||
    type === "mark:allow"
  );
}

/** True when `message` is the background's report of the changed parts that wait for approval. */
function isWaitingMessage(message: unknown): message is { type: "rescan:waiting"; count: number } {
  if (typeof message !== "object" || message === null) return false;
  const { type, count } = message as { type?: unknown; count?: unknown };
  return type === "rescan:waiting" && typeof count === "number";
}

/** Opens the changed-parts prompt for `count` waiting parts and closes it for 0; no-op until the cards mount. */
export function showWaitingParts(cards: CardHost | undefined, count: number): void {
  if (count > 0) cards?.pageChanged(count);
  else cards?.hidePageChanged();
}

/** Registers the page listener on the runtime; called once by the content script. */
export function registerContentScript(
  runtime: RuntimeLike,
  doc: Document,
  pageState?: () => PageState,
  gate: ContentGate = OPEN_GATE,
  lastAction: LastActionStore = createLastActionStore(),
  onChangedParts: (count: number) => void = () => undefined,
): void {
  let stopWatching: (() => void) | undefined;
  // Only the top frame announces its page: the background restores the page's marks from this message.
  const view = doc.defaultView;
  if (view !== null && view.top === view) {
    runtime.sendMessage({ type: "page:ready", url: doc.URL }).catch(() => undefined);
  }
  const overlay = createOverlayHost(runtime, pageState, () => gate.quizPinAllowed(), lastAction);
  attachImageMenus(doc, runtime, lastAction);
  const marks = createPageMarks();
  // Only menu changes and Undo set a drawn state; a scan seed in the store never reaches the marks.
  lastAction.onUserState((conceptId, state) => marks.setState(conceptId, state));
  runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (isWaitingMessage(message)) {
      onChangedParts(message.count);
      sendResponse(undefined);
      return false;
    }
    if (!isContentMessage(message)) return false;
    if (message.type === "watch" || message.type === "unwatch") {
      stopWatching?.();
      stopWatching = undefined;
      if (message.type === "watch") {
        stopWatching = watchPage(doc, () => {
          runtime.sendMessage({ type: "page:mutated" }).catch(() => undefined);
        });
      }
      sendResponse(undefined);
      return false;
    }
    sendResponse(handleContentMessage(message, doc, overlay, gate, marks));
    return false;
  });
}

/** The floating UI mounted in a page. */
interface FloatingUi {
  pin: Pin;
  cards: CardHost;
  /** Removes the pin, the cards and the page watcher. */
  dispose(): void;
}

/** Maps a scan card status to the float menu's scan state; an empty scan counts as done. */
export function pinScanState(status: ScanStatus): ScanState {
  switch (status.kind) {
    case "scanning":
      return { status: "running", ...status.progress };
    case "done":
    case "empty":
      return { status: "done" };
    case "error":
    case "refused":
    case "serverDown":
      return { status: "failed" };
    default: {
      const unhandled: never = status;
      throw new Error(`unknown scan status: ${JSON.stringify(unhandled)}`);
    }
  }
}

/**
 * Mounts the page cards and, in the same shadow root (which carries the card stylesheet), the floating
 * pin at its stored position. A pin button press opens the main card; after a scan the page is watched
 * and a change shows the page-changed prompt. The hover menus on highlighted words are attached by
 * the overlay host (registerContentScript), and so are the block menu and the image menu. The list
 * picker opens from the block menu's "Add all to list" button.
 */
export async function mountFloatingUi(
  doc: Document,
  storage: StorageArea,
  runtime: CardRuntime,
  gate: ContentGate = OPEN_GATE,
  lastAction: LastActionStore = createLastActionStore(),
  changes?: StorageChangeSource,
): Promise<FloatingUi> {
  let stopWatching: (() => void) | undefined;
  let undoLast: (() => void) | null = null;
  // The side panel holds the full views, so the card's Open panel button asks the background to open it.
  const openPanel = (): void => void runtime.sendMessage({ type: "card:openPanel" }).catch((err: unknown) => console.error(err));
  // Unset until mountPin resolves: a scan status that arrives before then has no pin to update.
  let pin: Pin | undefined;
  // The last scan state seen; applied to the pin once it mounts so an early status is not lost.
  let lastScan: ScanState | undefined;
  // The page facts the bar shows (new count, focus, server down); replayed to the pin on mount, as lastScan is.
  let lastPage: PageInfo | undefined;
  // The plugin theme is read before the card host mounts, so the pin and menu never paint in the other theme first.
  const theme = await new SettingsStore(storage).theme();
  // Focus mode is stored, so the card starts from the stored end time and writes each change back.
  const focusEnds = await new SettingsStore(storage).focusEnds();
  const cards = mountCardHost(doc, runtime, {
    theme,
    focusEnds,
    assistant: assistantApi(runtime),
    calibrationApi: calibrationApi(runtime),
    daily: dailyApi(runtime),
    // Starting today's five minutes from the card answers the reminder, so it is not counted as ignored.
    onDailyStart: () => {
      markActed(storage, Date.now()).catch((err: unknown) => console.error(err));
    },
    onFocusWrite: (endsAt) => {
      new SettingsStore(storage).setFocusEnds(endsAt).catch((err: unknown) => console.error(err));
    },
    onOpenPanel: openPanel,
    onUndoable: (undo) => {
      undoLast = undo;
      pin?.refreshUndo();
    },
    onScanned: () => {
      stopWatching?.();
      // The page watcher only drops the study match; the prompt comes from the waiting count of the background.
      stopWatching = watchPage(doc, () => cards.dropStudyMatch(), cards.element);
    },
    // The card's cross leaves the pin as its icon; the icon click opens the card again.
    onCollapse: () => pin?.collapse(),
    jokeAllowed: () => gate.jokeAllowed(),
    jokeSchedule: storedJokeSchedule(storage, () => Date.now()),
    onScanStatus: (status) => {
      lastScan = pinScanState(status);
      pin?.setStatus(lastScan);
    },
    onPageInfo: (info) => {
      lastPage = info;
      pin?.setPage(info);
    },
  });
  // The theme was changed in another context: re-read it (validated) so the card host follows, without a reload.
  let disposed = false;
  changes?.addListener((changed) => {
    if (disposed || changed[SETTINGS_KEYS.theme] === undefined) return;
    void new SettingsStore(storage)
      .theme()
      .then((next) => cards.setTheme(next))
      .catch(() => undefined);
  });
  // Focus mode was turned on or off in the panel or another tab: the card follows the stored end time.
  changes?.addListener((changed) => {
    if (disposed || changed[SETTINGS_KEYS.focusEndsAt] === undefined) return;
    void new SettingsStore(storage)
      .focusEnds()
      .then((endsAt) => cards.setFocusEnds(endsAt))
      .catch(() => undefined);
  });
  // The pin's Undo reverts the last menu state change; turning focus on is the card's own undo, taken when no menu change is recorded.
  let mounted: Pin;
  try {
    mounted = await mountPin(cards.shadow, new PinPositionStore(storage), {
      lastAction: () => lastAction.current()?.label ?? (undoLast === null ? null : TEXT_FOCUS_CONFIRM[0]),
      onUndo: () => {
        const action = lastAction.take();
        if (action !== null) {
          for (const message of undoMessages(action)) void runtime.sendMessage(message).catch(() => undefined);
          return;
        }
        const undo = undoLast;
        undoLast = null;
        undo?.();
      },
      // The mascot toggles the main card; the collapsed icon expands the pin and opens the card.
      onMascot: () => (cards.isOpen() ? cards.close() : cards.open()),
      onIconOpen: () => cards.open(),
      // The cards follow the pin: they open beside it and move with a drag, a screen switch or a resize.
      onMoved: (rect) => cards.anchorTo(rect),
    });
  } catch (error) {
    // A failed position read must not leave a half-mounted page: undo what was added.
    stopWatching?.();
    cards.dispose();
    throw error;
  }
  pin = mounted;
  if (lastScan !== undefined) mounted.setStatus(lastScan);
  if (lastPage !== undefined) mounted.setPage(lastPage);
  return {
    pin: mounted,
    cards,
    dispose(): void {
      disposed = true;
      stopWatching?.();
      cards.dispose();
      mounted.dispose();
    },
  };
}

// Content script entry: runs only where the extension runtime exists (not under tests).
if (typeof chrome !== "undefined" && chrome.runtime) {
  // The overlay reads focus mode and the core state from the floating cards once they are mounted.
  let floating: FloatingUi | undefined;
  const idle: PageState = { focusOn: false, offline: false };
  // The flag fails closed: until storage is read once (and if the read fails) exam mode counts as on.
  const rawFlag = new ExamModeFlag(chrome.storage.local, chrome.storage.onChanged);
  const flag = failClosedFlag(rawFlag);
  const gate = contentGate(flag);
  flag.load().catch(() => undefined);
  // One last-action record per page: the menus write it, the pin's Undo reads it. Each change refreshes the pin's Undo and the word marks.
  const lastAction: LastActionStore = createLastActionStore();
  followLastAction(lastAction, document, () => floating?.pin.refreshUndo());
  // The background reports how many changed parts wait for a yes.
  registerContentScript(chrome.runtime, document, () => floating?.cards.pageState() ?? idle, gate, lastAction, (count) =>
    showWaitingParts(floating?.cards, count),
  );
  // The rules the background stored at exam start; the bundled default until storage has them.
  let examRules: ExamRule[] = DEFAULT_RULES;
  chrome.storage.local
    .get(EXAM_RULES_KEY)
    .then((items) => {
      examRules = rulesFromStorage(items[EXAM_RULES_KEY]);
    })
    .catch(() => undefined);
  chrome.storage.onChanged.addListener((changed) => {
    const change = changed[EXAM_RULES_KEY];
    if (change !== undefined) examRules = rulesFromStorage(change.newValue);
  });
  // Readings are fire and forget: the content side never waits for the background to answer.
  watchExamQuestion(
    document,
    { isOn: () => flag.isOn(), sessionId: () => rawFlag.current()?.sessionId ?? null },
    (message) => void chrome.runtime.sendMessage(message).catch(() => undefined),
    (page) => readExamQuestions(page, examRules),
    (text) => void chrome.runtime.sendMessage({ type: "examMode:pageText", text }).catch(() => undefined),
  );
  // A failed mount is already cleaned up; the page works without the floating UI.
  mountFloatingUi(document, chrome.storage.local, chrome.runtime, gate, lastAction, chrome.storage.onChanged)
    .then((ui) => {
      floating = ui;
    })
    .catch(() => undefined);
}
