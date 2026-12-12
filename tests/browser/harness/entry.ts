// Test harness bundle for tests/browser/test_ui_flow.py: mounts the page overlay pieces that the
// content script does not wire yet (hover menu, Delete/Ignore buttons, review tree, pin) on sample.html. The pin's Undo is the only undo.
// Built with esbuild by the test fixture; it is never part of the extension.
import { renderReview } from "../../../extension/src/ui/panel/review";
import type { ReviewRow } from "../../../extension/src/messages";
import type { StorageArea } from "../../../extension/src/tokenStore";
import { CARD_RULES_CSS, PAGE_RULES_CSS } from "../../../extension/src/ui/cardCss";
import { STATUS_RULES_CSS } from "../../../extension/src/ui/panelCss";
import { SHARED_RULES_CSS } from "../../../extension/src/ui/sharedCss";
import { TOKENS_CSS } from "../../../extension/src/ui/tokens";
import { mountPin } from "../../../extension/src/ui/card/pin";
import { PinPositionStore } from "../../../extension/src/ui/card/pinPosition";
import { createShadowHost } from "../../../extension/src/ui/overlay/shadowHost";
import { attachHlHover } from "../../../extension/src/ui/overlay/hlMenu";
import { renderBlockMenu, renderConceptActions } from "../../../extension/src/ui/overlay/blockMenu";
import { renderPageChanged } from "../../../extension/src/ui/overlay/pageChanged";
import { placeQuizPin, renderQuizPin } from "../../../extension/src/ui/overlay/quizPin";
import { showExamUnreadable } from "../../../extension/src/ui/overlay/examModeUnreadable";
import { setOverlayTheme } from "../../../extension/src/ui/overlay/shadowHost";
import { placeBelow } from "../../../extension/src/overlayActions";
import type { Theme } from "../../../extension/src/settingsStore";

const UNDO_WINDOW_MS = 3000;
const STORAGE_KEY = "harness.storage";
const START_X = 200;
const START_Y = 200;

type Bag = Record<string, unknown>;
const readBag = (): Bag => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Bag;

/** Storage area backed by the page's localStorage, so a pin position survives a reload. */
const storage: StorageArea = {
  async get(key) {
    const all = readBag();
    return key in all ? { [key]: all[key] } : {};
  },
  async set(items) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readBag(), ...items }));
  },
  async remove(key) {
    const all = readBag();
    delete all[key];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  },
};

const ROWS: ReviewRow[] = [
  { conceptId: 1, label: "Alpha", state: "new", evidence: "", area: "Area one" },
  { conceptId: 2, label: "Beta", state: "known", evidence: "", area: "Area two" },
];

const log: { states: string[]; commits: string[] } = { states: [], commits: [] };
(window as unknown as { harnessLog: typeof log }).harnessLog = log;

const root = document.getElementById("h") as HTMLElement;
// The hover menu and the concept actions are still light-DOM pieces and take their rules from the page head;
// the pin lives in the shadow root below and carries its own stylesheet.
const style = document.createElement("style");
style.textContent = TOKENS_CSS + SHARED_RULES_CSS + STATUS_RULES_CSS + CARD_RULES_CSS + PAGE_RULES_CSS;
document.head.append(style);

attachHlHover(document.getElementById("word") as HTMLElement, {
  topicId: 1,
  word: "kata",
  item: { word: "kata", conceptId: 7, label: "Kata", definition: "A form.", state: "new", candidates: [] },
  offline: false,
  client: {
    chooseConcept: async () => undefined as never,
    reassignConcept: async () => undefined as never,
    undoConceptMerge: async () => undefined as never,
  },
  onState: (state) => {
    log.states.push(state);
  },
});

(document.getElementById("actions") as HTMLElement).append(
  renderConceptActions(document, {
    windowMs: UNDO_WINDOW_MS,
    onCommit: (action) => {
      log.commits.push(action);
    },
  }),
);

renderReview(document.getElementById("review") as HTMLElement, ROWS, { onSet: async () => undefined });

// The page-changed prompt, mounted only when the page asks for it (?prompt=1) so the layout test
// can check its box; every other test runs without it.
if (new URLSearchParams(window.location.search).has("prompt")) {
  renderPageChanged(document, {
    onAction: () => log.commits.push("rescan"),
    onBack: () => log.commits.push("back"),
  });
}

// The section overlays, mounted only when the page asks for them (?overlays=1) so the overlap test can
// measure them together: the section quiz pin, the exam unreadable notice and a block menu placed under
// the same block. ?theme=dark sets the plugin theme on the overlay hosts before they are made.
const overlayParams = new URLSearchParams(window.location.search);
if (overlayParams.has("overlays")) {
  const themeParam = overlayParams.get("theme");
  setOverlayTheme(document, themeParam === null ? undefined : (themeParam as Theme));
  const block = document.createElement("p");
  block.id = "overlay-block";
  block.textContent = "A section of the lesson text that the overlays sit beside.";
  (document.getElementById("lesson") as HTMLElement).append(block);
  const pin = renderQuizPin(document, { newConceptCount: 2, focus: false, offline: false }, { onStart: () => undefined });
  const pinCard = pin?.querySelector<HTMLElement>(".kata-quiz-pin");
  if (pinCard) placeQuizPin(pinCard, block);
  showExamUnreadable(document);
  placeBelow(renderBlockMenu(document, "ready"), block);
}

// The content script mounts its own pin at the bottom right; start this one at the top left so they do not overlap.
if (localStorage.getItem(STORAGE_KEY) === null) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ "kata.pinPosition": { x: START_X, y: START_Y } }));
}

const pinHost = createShadowHost(document, "h-pin");
void mountPin(pinHost.shadow, new PinPositionStore(storage), { lastAction: () => null, onUndo: () => undefined }).then(() => {
  root.dataset.ready = "1";
});
