import type { JSX } from "preact";
import { useRef, useState } from "preact/hooks";
import { askConfirm } from "../confirm";
import { mountPreact } from "../jsx/mount";
import "../jsx/webAwesomeTags";
import { LIST_DELETE_TEXT, PIN_TEXT } from "../strings";
import { type Clock, deferCommit, type DeferredCommit } from "../undo";

const { question: QUESTION, note: NOTE, delete: DELETE, cancel: CANCEL, error: ERROR } = LIST_DELETE_TEXT;
const UNDO = PIN_TEXT.undo;

/** Props of the delete-list screen: whether the last delete failed. */
export interface ListDeleteProps {
  error: boolean;
}

/** Delete runs once the undo window passes; Cancel leaves the list as it is. */
export interface ListDeleteActions {
  onDelete: () => void;
  onCancel?: () => void;
  /** Undo window in milliseconds before the delete is committed. */
  undoWindowMs: number;
  /** Timer source; tests inject a fake one. Defaults to the window clock. */
  clock?: Clock;
}

interface ListDeleteScreenProps {
  readonly props: ListDeleteProps;
  readonly actions: ListDeleteActions;
}

/** Delete list screen: the note, the inline confirm, the single Undo button and Cancel. */
function ListDelete({ props, actions }: ListDeleteScreenProps): JSX.Element {
  const screen = useRef<HTMLElement>(null);
  const [undoOpen, setUndoOpen] = useState(false);
  const pending = useRef<DeferredCommit | null>(null);
  // True while a confirm box is open: a second Delete click must not open another one.
  const confirming = useRef(false);

  const request = async (): Promise<void> => {
    const host = screen.current;
    if (host === null || confirming.current || pending.current?.pending) return;
    confirming.current = true;
    let ok: boolean;
    try {
      ok = await askConfirm(host, { message: QUESTION, confirmLabel: DELETE, cancelLabel: CANCEL });
    } finally {
      confirming.current = false;
    }
    if (!ok) return;
    pending.current = deferCommit(
      () => {
        setUndoOpen(false);
        actions.onDelete();
      },
      actions.undoWindowMs,
      actions.clock,
    );
    setUndoOpen(true);
  };

  return (
    <section class="list-delete" ref={screen}>
      <p class="note">{NOTE}</p>
      {props.error && <p class="error">{ERROR}</p>}
      <wa-button class="btn delete" type="button" onClick={() => void request()}>
        {DELETE}
      </wa-button>
      <div class="undo-slot">
        {undoOpen && (
          <wa-button
            class="btn undo"
            type="button"
            onClick={() => {
              if (pending.current?.undo()) setUndoOpen(false);
            }}
          >
            {UNDO}
          </wa-button>
        )}
      </div>
      {actions.onCancel && (
        <wa-button class="btn cancel" type="button" onClick={() => actions.onCancel?.()}>
          {CANCEL}
        </wa-button>
      )}
    </section>
  );
}

/**
 * Delete list: a Delete button asks for confirmation inline, then offers one Undo for the
 * undo window before onDelete runs. Only one delete is pending at a time.
 */
export function renderListDelete(props: ListDeleteProps, actions: ListDeleteActions): HTMLElement {
  return mountPreact(ListDelete, { props, actions });
}
