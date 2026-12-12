import { h, type JSX } from "preact";
import { useState } from "preact/hooks";
import type { LibraryApi } from "../../coreClientLibrary";
import { mountPreact } from "../jsx/mount";
import { IGNORED_LIST_TEXT, PIN_TEXT } from "../strings";

const {
  title: TITLE,
  note: NOTE,
  empty: EMPTY,
  restore: RESTORE,
  back: BACK,
  topic: TOPIC,
  word: WORD,
  restored: RESTORED,
  restoreFailed: RESTORE_FAILED,
} = IGNORED_LIST_TEXT;
// The shared "Undo" is read by key from PIN_TEXT, not by index.
const TEXT_UNDO = PIN_TEXT.undo;

/** The two ignored calls of the core client that Restore and Undo use. */
export type IgnoredClient = Pick<LibraryApi, "ignoreConcept" | "unignoreConcept">;

/**
 * Handlers that reach the core: Restore calls `unignoreConcept`, Undo calls `ignoreConcept` again.
 * A failed core call rejects (the list keeps the row); `onChanged` runs after a successful call so the
 * caller can redraw the list. A failing `onChanged` is logged, not rethrown: the core call already succeeded.
 */
export function ignoredClientHandlers(
  client: IgnoredClient,
  onChanged: (action: "restore" | "undo", conceptId: number) => void | Promise<void>,
  onBack?: () => void,
): IgnoredListHandlers {
  const notify = async (action: "restore" | "undo", conceptId: number) => {
    try {
      await onChanged(action, conceptId);
    } catch (err: unknown) {
      console.error(err);
    }
  };
  return {
    onRestore: async (conceptId) => {
      await client.unignoreConcept(conceptId);
      await notify("restore", conceptId);
    },
    onUndo: async (conceptId) => {
      await client.ignoreConcept(conceptId);
      await notify("undo", conceptId);
    },
    onBack,
  };
}

/**
 * Restore icon: a counter-clockwise arrow drawn as SVG, so no visible text is added. The button's title
 * and aria-label carry the name.
 */
function restoreIcon(): JSX.Element {
  return h(
    "svg",
    {
      class: "icon restore-icon",
      viewBox: "0 0 24 24",
      width: 16,
      height: 16,
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 2,
      "aria-hidden": "true",
    },
    h("path", { d: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" }),
    h("path", { d: "M3 3v5h5" }),
  );
}

/** One ignored concept on the list: its id, its label and its kind when the core tells it. */
export interface IgnoredRowView {
  conceptId: number;
  label: string;
  kind?: "topic" | "word";
}

/** Props of the ignored list: the rows, and the concept restored last (its Undo stays until the next action). */
interface IgnoredListProps {
  rows: IgnoredRowView[];
  restored?: IgnoredRowView;
}

/** Handlers of the ignored list. Restore and Undo call the ignored client; Back is hidden without it. */
export interface IgnoredListHandlers {
  onRestore: (conceptId: number) => void | Promise<void>;
  onUndo: (conceptId: number) => void | Promise<void>;
  onBack?: () => void;
}

/**
 * Ignored words and topics: "Nothing is ignored." when the list is empty, else one row per concept with
 * Restore. After a restore, "Restored." with Undo shows for that concept.
 */
export function renderIgnoredList(props: IgnoredListProps, handlers: IgnoredListHandlers): HTMLElement {
  return mountPreact(IgnoredListView, { ...props, handlers });
}

/** The list screen: the rows (or the empty line), the restored line with Undo, and Back when the handlers give one. */
function IgnoredListView({
  rows,
  restored,
  handlers,
}: IgnoredListProps & { handlers: IgnoredListHandlers }): JSX.Element {
  // A failed restore keeps the row in place and shows the restore-failed line; the rejection is caught so no unhandled rejection is raised.
  const [restoreFailed, setRestoreFailed] = useState(false);
  const restore = async (conceptId: number): Promise<void> => {
    try {
      await handlers.onRestore(conceptId);
    } catch {
      setRestoreFailed(true);
    }
  };
  // A failed Undo rejects; the catch keeps the "Restored." line in place, so no unhandled rejection is raised.
  const undo = async (conceptId: number): Promise<void> => {
    try {
      await handlers.onUndo(conceptId);
    } catch {
      // The core call failed: the Restored line stays.
    }
  };
  const onBack = handlers.onBack;
  return h(
    "section",
    { class: "ignored-list" },
    h("h2", null, TITLE),
    h("p", { class: "note" }, NOTE),
    rows.length === 0
      ? h("p", { class: "empty" }, EMPTY)
      : [
          h(
            "ul",
            null,
            rows.map((row) =>
              h(
                "li",
                { class: "ignored-row" },
                h("span", { class: "label" }, row.label),
                row.kind !== undefined ? h("span", { class: "kind" }, row.kind === "topic" ? TOPIC : WORD) : null,
                h(
                  "wa-button",
                  {
                    class: "btn restore",
                    type: "button",
                    "aria-label": RESTORE,
                    title: RESTORE,
                    onClick: () => void restore(row.conceptId),
                  },
                  restoreIcon(),
                ),
              ),
            ),
          ),
          h("p", { class: "restore-status" }, restoreFailed ? RESTORE_FAILED : undefined),
        ],
    restored !== undefined
      ? h(
          "p",
          { class: "restored" },
          h("span", { class: "restored-text" }, `${RESTORED} ${restored.label}`),
          h("button", { type: "button", class: "btn undo", onClick: () => void undo(restored.conceptId) }, TEXT_UNDO),
        )
      : null,
    onBack ? h("button", { type: "button", class: "btn back", onClick: () => onBack() }, BACK) : null,
  );
}
