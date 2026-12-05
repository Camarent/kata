import { Fragment, h, type JSX } from "preact";
import { useRef, useState } from "preact/hooks";
import type { ReviewState } from "../messages";
import { mountPreact } from "./jsx/mount";
import { userMessage } from "./userMessage";

/** Menu order: New, Learning, Known. */
export const STATE_ORDER: readonly ReviewState[] = ["new", "learning", "known"];

const STATE_LABEL: Record<ReviewState, string> = { new: "New", learning: "Learning", known: "Known" };

/** Element of each state button: a native button (the page overlay) or a Web Awesome wa-button (the panel). */
export type StateButtonTag = "button" | "wa-button";

interface StateMenuProps {
  readonly current: ReviewState | null;
  readonly onChoose: (state: ReviewState) => void | Promise<void>;
  readonly tag: StateButtonTag;
}

/** The state buttons and the note line; the note holds the message of a rejected choice. */
function StateMenu(props: StateMenuProps): JSX.Element {
  const [note, setNote] = useState("");
  const clicks = useRef(0);
  const buttons = STATE_ORDER.map((state) => {
    const label = STATE_LABEL[state];
    return h(
      props.tag,
      {
        key: state,
        type: "button",
        class: `state-button state-${state}`,
        title: label,
        "aria-label": label,
        "aria-pressed": String(state === props.current),
        onClick: () => {
          setNote("");
          clicks.current += 1;
          const click = clicks.current;
          // A rejected choice shows its error in the note, as the sidepanel course rows do.
          // A later click supersedes an earlier one, so only the latest click may write the note.
          new Promise<void>((resolve) => resolve(props.onChoose(state))).catch((err: unknown) => {
            if (click !== clicks.current) return;
            setNote(userMessage(err));
          });
        },
      },
      label,
    );
  });
  return h(Fragment, null, ...buttons, h("span", { class: "note" }, note));
}

/**
 * Row of icon-style state buttons in STATE_ORDER. The current state button has aria-pressed="true",
 * the others "false"; a null current marks none. Click calls onChoose with that state. The tag picks the
 * button element; the default is the native button used by the page overlay.
 */
export function renderStateMenu(
  current: ReviewState | null,
  onChoose: (state: ReviewState) => void | Promise<void>,
  tag: StateButtonTag = "button",
): HTMLElement {
  const menu = mountPreact(StateMenu, { current, onChoose, tag });
  menu.className = "state-menu";
  menu.setAttribute("role", "group");
  return menu;
}
