/**
 * List picker: the page overlay card that adds a concept to one of the user's lists.
 * Lists are radio rows with their concept counts; Add confirms the chosen one.
 * Text comes from the approved strings; the list names and counts come from the caller.
 */
import { h, type ComponentChild } from "preact";
import { useRef, useState } from "preact/hooks";
import { LIST_PICKER_TEXT, TEXT_LIST_EDIT, listPickerRowLabel } from "../strings";
import { createShadowHost } from "./shadowHost";
import { type OverlayState, overlayStatus } from "./blockMenu";

const TITLE = LIST_PICKER_TEXT.title;
const PROMPT = LIST_PICKER_TEXT.prompt;
const NO_LISTS = LIST_PICKER_TEXT.noLists;
const ADD = LIST_PICKER_TEXT.add;
const NEW_LIST = LIST_PICKER_TEXT.newList;
const CANCEL = LIST_PICKER_TEXT.cancel;
const ERROR_LOAD = LIST_PICKER_TEXT.loadFailed;
const [NAME_LABEL, SAVE, NAME_CANCEL, SAVE_ERROR, DUPLICATE_ERROR] = TEXT_LIST_EDIT;

/** Id of the host element that carries the list picker's shadow root. */
const LIST_PICKER_HOST_ID = "kata-list-picker-host";

/** One list row: its name and the number of concepts it holds. */
export interface PickerList {
  name: string;
  count: number;
}

/**
 * Callbacks of the list picker: `onPick` gets the chosen list name when Add is pressed, `onNew` opens
 * list creation. Without `onNew` the New list button is not shown.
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
}: { state: OverlayState; lists: readonly PickerList[] } & ListPickerActions): ComponentChild {
  const busy = state === "loading";
  // Lists are only shown when the state is ready; loading and failed states show no stale names.
  const rows = state === "ready" ? lists : [];
  const [selected, setSelected] = useState<string | null>(null);
  const status = overlayStatus(state, { empty: NO_LISTS, error: ERROR_LOAD });
  return h(
    "div",
    { className: "list-picker" },
    h("h2", null, TITLE),
    h("p", null, PROMPT),
    h(
      "div",
      { className: "menu-list" },
      rows.map((list) =>
        h(
          "label",
          { className: "list-row" },
          h("input", {
            type: "radio",
            name: "list-picker-choice",
            value: list.name,
            checked: selected === list.name,
            disabled: busy,
            // Click, not change: a radio fires click on every choice, arrow keys included.
            onClick: () => setSelected(list.name),
          }),
          h("span", null, listPickerRowLabel(list.name, list.count)),
        ),
      ),
      h(
        "button",
        {
          type: "button",
          className: "btn list-picker-add",
          disabled: busy || selected === null,
          onClick: () => {
            if (selected !== null) onPick(selected);
          },
        },
        ADD,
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
  lists: readonly PickerList[],
  actions: ListPickerActions,
): HTMLElement {
  const overlay = createShadowHost(doc, LIST_PICKER_HOST_ID);
  overlay.mount(h(ListPickerCard, { state, lists, ...actions }));
  return overlay.host;
}

/** Why the last save of a new list was refused: null for none. */
export type ListNameError = null | "save" | "duplicate";

/** Callbacks of the new list form: `onSave` gets the typed name, trimmed. */
export interface ListNameActions {
  onSave(name: string): void;
  onCancel(): void;
}

/**
 * New list form as a Preact component. It uses a plain input: the panel's list-edit screen is built on
 * custom elements, which a content script cannot register.
 */
function ListNameCard({ error, onSave, onCancel }: { error: ListNameError } & ListNameActions): ComponentChild {
  const field = useRef<HTMLInputElement>(null);
  return h(
    "div",
    { className: "list-picker" },
    h(
      "label",
      { className: "list-name" },
      h("span", null, NAME_LABEL),
      h("input", { ref: field, type: "text", className: "list-name-input" }),
    ),
    error !== null && h("p", { className: "menu-status" }, error === "duplicate" ? DUPLICATE_ERROR : SAVE_ERROR),
    h(
      "button",
      { type: "button", className: "btn list-name-save", onClick: () => onSave((field.current?.value ?? "").trim()) },
      SAVE,
    ),
    h("button", { type: "button", className: "btn list-name-cancel", onClick: () => onCancel() }, NAME_CANCEL),
  );
}

/** Builds the new list form in the list picker's shadow root host. */
export function renderListName(doc: Document, error: ListNameError, actions: ListNameActions): HTMLElement {
  const overlay = createShadowHost(doc, LIST_PICKER_HOST_ID);
  overlay.mount(h(ListNameCard, { error, ...actions }));
  return overlay.host;
}
