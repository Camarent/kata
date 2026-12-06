import { h, type ComponentChild } from "preact";
import { useState } from "preact/hooks";
import type { CoreClient } from "../../coreClient";
import type { ScanConceptCandidate } from "../../coreClientTypes";
import { HL_HOVER_MENU_TEXT, HL_WHICH_ONE_TEXT } from "../strings";
import { userMessage } from "../userMessage";
import { createShadowHost } from "./shadowHost";

export interface WhichOneOptions {
  topicId: number;
  word: string;
  candidates: ScanConceptCandidate[];
  /** Offline: the list is not offered; the offline copy shows in its place. */
  offline?: boolean;
  client: Pick<CoreClient, "chooseConcept">;
  /** Runs after the choice is remembered for this page topic. */
  onPick: (candidate: ScanConceptCandidate) => void | Promise<void>;
}

/** Id of the host element that carries the which-one list's shadow root. */
const WHICH_ONE_HOST_ID = "kata-which-one-host";

/**
 * The "Which one?" list as a Preact component. Offline replaces the list with the offline copy;
 * empty draws no candidate buttons; loading (a pick is being saved) disables them and sets
 * aria-busy. A failed choice shows its message under the list (error). The approved screen
 * inventory has no loading or empty copy, so those two states draw no text.
 */
function WhichOneList({ opts }: { opts: WhichOneOptions }): ComponentChild {
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const choose = (candidate: ScanConceptCandidate): void => {
    setNote("");
    setSaving(true);
    new Promise<void>((resolve) => resolve(opts.client.chooseConcept(opts.topicId, opts.word, candidate.conceptId)))
      .then(() => opts.onPick(candidate))
      .catch((err: unknown) => {
        setNote(userMessage(err));
      })
      .finally(() => {
        setSaving(false);
      });
  };
  let body: ComponentChild;
  if (opts.offline === true) {
    body = h("p", { className: "offline" }, HL_HOVER_MENU_TEXT.offline);
  } else if (opts.candidates.length === 0) {
    body = null;
  } else {
    body = h(
      "ul",
      { className: "candidates", "aria-busy": saving ? "true" : undefined },
      opts.candidates.map((candidate) =>
        h(
          "li",
          null,
          h(
            "button",
            { type: "button", className: "candidate", disabled: saving, onClick: () => choose(candidate) },
            candidate.label,
          ),
        ),
      ),
    );
  }
  // The inventory sample ends in "window"; the real word replaces it.
  return h(
    "div",
    { className: "hl-which-one" },
    h("h2", { className: "title" }, HL_WHICH_ONE_TEXT.title),
    h("p", { className: "word" }, HL_WHICH_ONE_TEXT.wordTemplate.split("window").join(opts.word)),
    body,
    h("p", { className: "note" }, note),
  );
}

/**
 * "Which one?" list: every concept the written word can mean. Picking one remembers it for this
 * page topic (chooseConcept), then calls onPick. A failed choice shows its error under the list.
 * The list renders in its own open shadow root; the returned host holds that root.
 */
export function renderWhichOne(opts: WhichOneOptions): HTMLElement {
  const overlay = createShadowHost(document, WHICH_ONE_HOST_ID);
  overlay.mount(h(WhichOneList, { opts }));
  return overlay.host;
}
