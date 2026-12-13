import type { JSX } from "preact";
import { mountPreact } from "../jsx/mount";
import "../jsx/webAwesomeTags";
import { TEXT_LIST_DETAIL } from "../strings";

const [TITLE, DRAFT_NOTE, RENAME, DELETE, REMOVE, ADD_TOPIC, GENERATE, BACK, EMPTY, ERROR] = TEXT_LIST_DETAIL;

/** Data state of the list: ready shows the concepts; loading shows no rows and no line; empty and error show one status line. */
export type ListDetailState = "loading" | "ready" | "empty" | "error";

/** Props of the list-detail screen: the list name, its state and its concept labels in order. */
interface ListDetailProps {
  name: string;
  state: ListDetailState;
  concepts: string[];
}

/** User actions on the list. Each button appears only when its handler is present. */
interface ListDetailActions {
  onRename?: () => void;
  onDelete?: () => void;
  onRemove?: (index: number) => void;
  onAddTopic?: () => void;
  onGenerate?: () => void;
  onBack?: () => void;
}

interface ListDetailScreenProps {
  readonly props: ListDetailProps;
  readonly actions: ListDetailActions;
}

/** The concepts with Remove, or the one status line when the list is empty or failed to load. */
function ListBody({ props, actions }: ListDetailScreenProps): JSX.Element {
  if (props.state === "error") return <p class="status">{ERROR}</p>;
  if (props.state === "empty") return <p class="empty">{EMPTY}</p>;
  if (props.state === "loading") return <></>;
  return (
    <ul class="concepts">
      {props.concepts.map((label, index) => (
        <li key={index} class="concept">
          <span class="label">{label}</span>
          {actions.onRemove && (
            <wa-button class="btn remove" type="button" onClick={() => actions.onRemove?.(index)}>
              {REMOVE}
            </wa-button>
          )}
        </li>
      ))}
    </ul>
  );
}

function ListDetail({ props, actions }: ListDetailScreenProps): JSX.Element {
  return (
    <section class="list-detail">
      <h2>{TITLE}</h2>
      <h3 class="list-name">{props.name}</h3>
      <p class="note">{DRAFT_NOTE}</p>
      <ListBody props={props} actions={actions} />
      {actions.onRename && (
        <wa-button class="btn rename" type="button" onClick={() => actions.onRename?.()}>
          {RENAME}
        </wa-button>
      )}
      {actions.onAddTopic && (
        <wa-button class="btn add-topic" type="button" onClick={() => actions.onAddTopic?.()}>
          {ADD_TOPIC}
        </wa-button>
      )}
      {actions.onGenerate && (
        <wa-button
          class="btn generate"
          type="button"
          disabled={props.state !== "ready"}
          onClick={() => actions.onGenerate?.()}
        >
          {GENERATE}
        </wa-button>
      )}
      {actions.onDelete && (
        <wa-button class="btn delete" type="button" onClick={() => actions.onDelete?.()}>
          {DELETE}
        </wa-button>
      )}
      {actions.onBack && (
        <wa-button class="btn back" type="button" onClick={() => actions.onBack?.()}>
          {BACK}
        </wa-button>
      )}
    </section>
  );
}

/**
 * List detail: the name, the draft note, the concepts with Remove, and the actions. Empty and
 * error states show their status line in place of the concepts. Generate course is off unless
 * the list is ready.
 */
export function renderListDetail(props: ListDetailProps, actions: ListDetailActions): HTMLElement {
  return mountPreact(ListDetail, { props, actions });
}
