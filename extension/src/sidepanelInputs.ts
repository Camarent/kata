/** A text input's typed value, focus and caret, kept across a redraw. */
interface InputSnapshot {
  value: string;
  focused: boolean;
  selection: [number, number] | null;
}

/** The local model sections: the modelhost section and the settings form. Only their inputs keep typed values across a redraw. */
const LOCAL_MODEL_SECTIONS = "section.local-model, section.local-model-settings";

/** The add-source paste box: its typed text, focus and caret survive every redraw. */
const PASTE_BOX = "section.source-add textarea[aria-label]";

/** A text field whose typed value, focus and caret are kept across a redraw. */
type TextField = HTMLInputElement | HTMLTextAreaElement;

/** The labelled inputs inside the local model sections of root. */
function localModelInputs(root: HTMLElement): HTMLInputElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(LOCAL_MODEL_SECTIONS)).flatMap((section) =>
    Array.from(section.querySelectorAll<HTMLInputElement>("input[aria-label]")),
  );
}

/** The fields kept across a redraw: the local model inputs and the add-source paste box. */
function keptFields(root: HTMLElement): TextField[] {
  return [...localModelInputs(root), ...Array.from(root.querySelectorAll<HTMLTextAreaElement>(PASTE_BOX))];
}

/** The kept fields by aria-label (each field names itself uniquely), read before a redraw. */
export function snapshotInputs(root: HTMLElement): Map<string, InputSnapshot> {
  const snapshot = new Map<string, InputSnapshot>();
  keptFields(root).forEach((input) => {
    const { selectionStart, selectionEnd } = input;
    snapshot.set(input.getAttribute("aria-label") ?? "", {
      value: input.value,
      focused: document.activeElement === input,
      selection: selectionStart === null || selectionEnd === null ? null : [selectionStart, selectionEnd],
    });
  });
  return snapshot;
}

/**
 * Puts the typed values, focus and caret back into the rebuilt fields; a field with no snapshot is left alone.
 * The paste box is always restored; the local model fields only when restoreLocalModel is true (a saved
 * local model draw shows its stored values instead).
 */
export function restoreInputs(
  root: HTMLElement,
  snapshot: Map<string, InputSnapshot>,
  restoreLocalModel: boolean,
): void {
  const fields = restoreLocalModel
    ? keptFields(root)
    : Array.from(root.querySelectorAll<HTMLTextAreaElement>(PASTE_BOX));
  fields.forEach((input) => {
    const saved = snapshot.get(input.getAttribute("aria-label") ?? "");
    if (saved === undefined) return;
    input.value = saved.value;
    if (!saved.focused) return;
    input.focus();
    if (saved.selection !== null) input.setSelectionRange(saved.selection[0], saved.selection[1]);
  });
}
