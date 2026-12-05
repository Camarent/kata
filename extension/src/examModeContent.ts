import { EXAM_MODE_KEY, ExamModeFlag } from "./examMode";

/** The content script's view of exam mode: the flag now, and a call on every change in any tab. */
export interface ContentExamMode {
  isOn(): boolean;
  /** Calls listener after each change of the flag; returns the function that removes it. */
  subscribe(listener: () => void): () => void;
}

let shared: ContentExamMode | undefined;

/** Off and silent where no extension runtime exists (plain page tests): no storage to watch. */
const inert: ContentExamMode = { isOn: () => false, subscribe: () => () => undefined };

/** The one content-side exam-mode view, created on first use over chrome.storage.local. */
export function contentExamMode(): ContentExamMode {
  if (shared) return shared;
  if (typeof chrome === "undefined" || !chrome.runtime) return inert;
  // The flag registers its storage listener first, so its cache is current when subscribers run.
  const flag = new ExamModeFlag(chrome.storage.local, chrome.storage.onChanged);
  const listeners = new Set<() => void>();
  // The first read is async: tell subscribers once it lands, so a pin drawn before it shows the dot.
  flag
    .load()
    .then(() => {
      for (const listener of listeners) listener();
    })
    .catch(() => undefined);
  chrome.storage.onChanged.addListener((changes) => {
    if (changes[EXAM_MODE_KEY] === undefined) return;
    for (const listener of listeners) listener();
  });
  shared = {
    isOn: () => flag.isOn(),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return shared;
}

/** Asks the background to start (on) or end (off) exam mode. Fire and forget: no core call here. */
export function toggleExamMode(on: boolean): void {
  const type = on ? "panel:examMode:start" : "panel:examMode:end";
  chrome.runtime.sendMessage({ type }).catch(() => undefined);
}
