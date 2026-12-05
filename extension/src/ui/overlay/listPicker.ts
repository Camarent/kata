/**
 * List picker: the page overlay card that adds a concept to one of the user's lists.
 * Text comes from the approved strings; the list names come from the caller.
 */
import { h, type ComponentChild } from "preact";
import { LIST_PICKER_TEXT } from "../strings";
import { createShadowHost } from "./shadowHost";
import { type OverlayState, overlayStatus } from "./blockMenu";

const TITLE = LIST_PICKER_TEXT.title;
const PROMPT = LIST_PICKER_TEXT.prompt;
const NO_LISTS = LIST_PICKER_TEXT.noLists;
const NEW_LIST = LIST_PICKER_TEXT.newList;
const CANCEL = LIST_PICKER_TEXT.cancel;
const ERROR_LOAD = LIST_PICKER_TEXT.loadFailed;

/** Id of the host element that carries the list picker's shadow root. */
const LIST_PICKER_HOST_ID = "kata-list-picker-host";

/**
 * Callbacks of the list picker: `onPick` gets the chosen list name, `onNew` opens list creation.
 * Without `onNew` the New list button is not shown (list creation is not wired yet).
 */
export interface ListPickerActions {
  onPick(list: string): void;
  onNew?: () => void;
  onCancel(): void;
}

/** List picker card as a Preact component. Lists show only in the ready state. */
function ListPickerCard({
  state,
  lists,
  onPick,
  onNew,
  onCancel,
}: { state: OverlayState; lists: readonly string[] } & ListPickerActions): ComponentChild {
  const busy = state === "loading";
  // Lists are only shown when the state is ready; loading and failed states show no stale names.
  const names = state === "ready" ? lists : [];
  const status = overlayStatus(state, { empty: NO_LISTS, error: ERROR_LOAD });
  return h(
    "div",
    { className: "list-picker" },
    h("h2", null, TITLE),
    h("p", null, PROMPT),
    h(
      "div",
      { className: "menu-list" },
      names.map((name) =>
        h("button", { type: "button", className: "btn", disabled: busy, onClick: () => onPick(name) }, name),
      ),
      onNew !== undefined &&
        h(
          "button",
          { type: "button", className: "btn list-picker-new", disabled: busy, onClick: () => onNew() },
          NEW_LIST,
        ),
      h(
        "button",
        { type: "button", className: "btn list-picker-cancel", onClick: () => onCancel() },
        CANCEL,
      ),
    ),
    h("p", { className: "menu-status" }, status ?? undefined),
  );
}

/** Builds the list picker card in its own open shadow root; the returned host holds that root. */
export function renderListPicker(
  doc: Document,
  state: OverlayState,
  lists: readonly string[],
  actions: ListPickerActions,
): HTMLElement {
  const overlay = createShadowHost(doc, LIST_PICKER_HOST_ID);
  overlay.mount(h(ListPickerCard, { state, lists, ...actions }));
  return overlay.host;
}
