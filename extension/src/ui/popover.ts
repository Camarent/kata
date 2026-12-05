import { h, type JSX } from "preact";
import { mountPreact } from "./jsx/mount";

export interface Popover {
  /** The popover box; the caller places it in the page. Starts hidden. */
  readonly element: HTMLElement;
  readonly isOpen: boolean;
  open(): void;
  /** Hides the box and removes the document listeners. Safe to call when already closed. */
  close(): void;
}

interface PopoverBoxProps {
  readonly content: HTMLElement;
}

/** The hidden box; its ref moves the caller's content element inside it. */
function PopoverBox(props: PopoverBoxProps): JSX.Element {
  return h("div", {
    class: "kata-popover",
    hidden: true,
    ref: (node: HTMLDivElement | null) => {
      if (node) node.append(props.content);
    },
  });
}

/**
 * Popover with content. It opens with open() and closes on Escape or on a mousedown/click outside
 * both the popover and its anchor. Document listeners exist only while it is open.
 */
export function createPopover(anchor: HTMLElement, content: HTMLElement): Popover {
  const host = mountPreact(PopoverBox, { content });
  const element = host.firstElementChild;
  if (!(element instanceof HTMLElement)) throw new Error("popover box did not render");
  let isOpen = false;

  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") popover.close();
  };
  const onOutside = (event: Event): void => {
    // composedPath keeps the real target inside an open shadow root; event.target alone is
    // retargeted to the shadow host, which would read as an outside click and close the popover
    // before the click reaches a button inside it.
    const path = event.composedPath();
    if (path.includes(element) || path.includes(anchor)) return;
    popover.close();
  };

  const popover: Popover = {
    element,
    get isOpen() {
      return isOpen;
    },
    open(): void {
      if (isOpen) return;
      isOpen = true;
      element.hidden = false;
      document.addEventListener("keydown", onKeydown);
      document.addEventListener("mousedown", onOutside, true);
      document.addEventListener("click", onOutside, true);
    },
    close(): void {
      if (!isOpen) return;
      isOpen = false;
      element.hidden = true;
      document.removeEventListener("keydown", onKeydown);
      document.removeEventListener("mousedown", onOutside, true);
      document.removeEventListener("click", onOutside, true);
    },
  };
  return popover;
}
