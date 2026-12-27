import type { JSX } from "preact";
import { useRef, useState } from "preact/hooks";
import { mountPreact } from "../jsx/mount";
import type { WaInput } from "../jsx/webAwesomeTags";
import { TEXT_LIST_EDIT } from "../strings";

const [LABEL, SAVE, CANCEL, SAVE_ERROR, DUPLICATE_ERROR] = TEXT_LIST_EDIT;

/** Error shown under the name field: null for none, else the failed reason. */
export type ListEditError = null | "save" | "duplicate";

/** Props of the name-a-list screen: the current name and the error from the last try, if any. */
interface ListEditProps {
  name: string;
  error: ListEditError;
}

/** Save gets the typed name, trimmed; Cancel leaves the name as it was. */
interface ListEditActions {
  onSave: (name: string) => void;
  onCancel: () => void;
}

const ERROR_TEXT: Record<Exclude<ListEditError, null>, string> = {
  save: SAVE_ERROR,
  duplicate: DUPLICATE_ERROR,
};

interface ListEditScreenProps {
  readonly props: ListEditProps;
  readonly actions: ListEditActions;
}

function ListEdit({ props, actions }: ListEditScreenProps): JSX.Element {
  const field = useRef<WaInput>(null);
  // The typed name is the state: a redraw passes it back as the value, so Preact never resets the field to the first name.
  const [name, setName] = useState(props.name);
  return (
    <section class="list-edit">
      <label class="name-field">
        <span class="label">{LABEL}</span>
        <wa-input ref={field} class="name-input" type="text" value={name} onInput={() => setName(field.current?.value ?? "")} />
      </label>
      {props.error !== null && <p class="error">{ERROR_TEXT[props.error]}</p>}
      <wa-button class="btn save" type="button" onClick={() => actions.onSave((field.current?.value ?? "").trim())}>
        {SAVE}
      </wa-button>
      <wa-button class="btn cancel" type="button" onClick={() => actions.onCancel()}>
        {CANCEL}
      </wa-button>
    </section>
  );
}

/** Name a list: one text field with its label, the error line when there is one, Save and Cancel. */
export function renderListEdit(props: ListEditProps, actions: ListEditActions): HTMLElement {
  return mountPreact(ListEdit, { props, actions });
}
