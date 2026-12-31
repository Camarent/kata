import { Fragment, h, type JSX } from "preact";
import { useRef, useState } from "preact/hooks";
import type { ReviewState } from "../messages";
import { mountPreact } from "./jsx/mount";
import { userMessage } from "./userMessage";

/** Menu order: New, Learning, Known. */
export const STATE_ORDER: readonly ReviewState[] = ["new", "learning", "known"];

/** The state names New, Learning and Known, as the menu and the graph rows show them. */
export const STATE_LABEL: Record<ReviewState, string> = { new: "New", learning: "Learning", known: "Known" };

/** Icon paths per state (24 px grid, stroked); the button shows the icon only, the name is in title and aria-label. */
const STATE_ICON_PATH: Record<ReviewState, string> = {
  new: "M12 5v14M5 12h14",
  learning: "M12 3a9 9 0 0 1 0 18z",
  known: "M5 12.5l4.5 4.5L19 7.5",
};

/** Element of each state button: a native button (the page overlay) or a Web Awesome wa-button (the panel). */
export type StateButtonTag = "button" | "wa-button";

interface StateMenuProps {
  readonly current: ReviewState | null;
  readonly onChoose: (state: ReviewState) => void | Promise<void>;
  readonly tag: StateButtonTag;
  readonly disabled: boolean;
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
        disabled: props.disabled,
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
      h(
        "svg",
        { class: "state-icon", viewBox: "0 0 24 24", "aria-hidden": "true", focusable: "false" },
        h("path", { d: STATE_ICON_PATH[state] }),
      ),
    );
  });
  return h(Fragment, null, ...buttons, h("span", { class: "note" }, note));
}

/**
 * Row of icon-style state buttons in STATE_ORDER. The current state button has aria-pressed="true",
 * the others "false"; a null current marks none. Click calls onChoose with that state. The tag picks the
 * button element; the default is the native button used by the page overlay. `disabled` disables every
 * state button (a menu still loading its state).
 */
export function renderStateMenu(
  current: ReviewState | null,
  onChoose: (state: ReviewState) => void | Promise<void>,
  tag: StateButtonTag = "button",
  disabled = false,
  host?: HTMLElement,
): HTMLElement {
  // A caller passes the host it drew the menu into before, so the menu is redrawn in place.
  const menu = mountPreact(StateMenu, { current, onChoose, tag, disabled }, host);
  menu.className = "state-menu";
  menu.setAttribute("role", "group");
  return menu;
}
