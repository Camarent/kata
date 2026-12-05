import type { JSX } from "preact";
import { mountPreact } from "../jsx/mount";
import "../jsx/webAwesomeTags";
import { TEXT_SOURCE_CONFIRM_TREE } from "../strings";

const [TITLE, NOTE, REMOVE, ADD, CANCEL, FAILED] = TEXT_SOURCE_CONFIRM_TREE;

/** Props of the confirm-new-topics screen: the proposed topic labels and whether the read failed. */
export interface SourceConfirmProps {
  topics: string[];
  failed: boolean;
}

/** Actions of the confirm-new-topics screen; each runs only on a click. */
export interface SourceConfirmHandlers {
  onRemove: (index: number) => void;
  onAddToTrack: () => void;
  onCancel: () => void;
}

interface SourceConfirmScreenProps {
  readonly props: SourceConfirmProps;
  readonly handlers: SourceConfirmHandlers;
}

/** Confirm new topics screen body: the topic rows with Remove and the note, or the failed line, then the actions. */
function SourceConfirm({ props, handlers }: SourceConfirmScreenProps): JSX.Element {
  return (
    <section class="source-confirm">
      <h2>{TITLE}</h2>
      {props.failed ? (
        <p class="status error">{FAILED}</p>
      ) : (
        <>
          <ul>
            {props.topics.map((topic, index) => (
              <li key={index} class="topic">
                <span class="label">{topic}</span>
                <wa-button class="btn remove" type="button" onClick={() => handlers.onRemove(index)}>
                  {REMOVE}
                </wa-button>
              </li>
            ))}
          </ul>
          <p class="note">{NOTE}</p>
        </>
      )}
      <wa-button
        class="btn add-to-track"
        type="button"
        disabled={props.failed || props.topics.length === 0}
        onClick={() => handlers.onAddToTrack()}
      >
        {ADD}
      </wa-button>
      <wa-button class="btn cancel" type="button" onClick={() => handlers.onCancel()}>
        {CANCEL}
      </wa-button>
    </section>
  );
}

/**
 * Confirm new topics: one row per proposed topic with a Remove button, then the note that the
 * concepts join the track at once, then Add to track and Cancel. Nothing joins the track until
 * Add to track is clicked. A failed read shows "Could not read this source." instead of the list.
 */
export function renderSourceConfirm(props: SourceConfirmProps, handlers: SourceConfirmHandlers): HTMLElement {
  return mountPreact(SourceConfirm, { props, handlers });
}
