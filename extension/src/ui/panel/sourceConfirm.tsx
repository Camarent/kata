import type { JSX } from "preact";
import { mountPreact } from "../jsx/mount";
import "../jsx/webAwesomeTags";
import { TEXT_SOURCE_CONFIRM_TREE } from "../strings";
import type { TrackTree, TrackTreePath } from "../../trackTree";
import { leftOutText } from "../failureMessages";

const [TITLE, NOTE, REMOVE, ADD, CANCEL, FAILED, ADD_FAILED] = TEXT_SOURCE_CONFIRM_TREE;

/** Props of the confirm-new-topics screen: the area > topic > concept tree and whether the read failed. */
interface SourceConfirmProps {
  tree: TrackTree;
  failed: boolean;
  /** Why the read failed, shown as plain text under the failed line; unset when the read did not fail. */
  reason?: string | undefined;
  /** The last Add to track was refused: the failed-add line shows under the tree; the tree stays. */
  addFailed?: boolean | undefined;
  /** Parts of the page left out for secret text; the count line shows under the tree when above 0. */
  leftOut?: number | undefined;
}

/** Actions of the confirm-new-topics screen; each runs only on a click. */
export interface SourceConfirmHandlers {
  onRemove: (path: TrackTreePath) => void;
  onAddToTrack: () => void;
  onCancel: () => void;
}

interface SourceConfirmScreenProps {
  readonly props: SourceConfirmProps;
  readonly handlers: SourceConfirmHandlers;
}

/**
 * Confirm new topics screen body: the nested tree with a Remove button on every area, topic and
 * concept row, or the failed line, then the note and the actions. Labels are text, never markup.
 */
function SourceConfirm({ props, handlers }: SourceConfirmScreenProps): JSX.Element {
  return (
    <section class="source-confirm">
      <h2>{TITLE}</h2>
      {props.failed ? (
        <>
          <p class="status error">{FAILED}</p>
          {props.reason !== undefined && <p class="status reason">{props.reason}</p>}
        </>
      ) : (
        <>
          <ul class="tree">
            {props.tree.map((area) => (
              <li key={`area:${area.area}`} class="area">
                <span class="label">{area.area}</span>
                <wa-button
                  class="btn remove"
                  type="button"
                  onClick={() => handlers.onRemove({ level: "area", area: area.area })}
                >
                  {REMOVE}
                </wa-button>
                <ul>
                  {area.topics.map((topic) => (
                    <li key={`topic:${topic.topic}`} class="topic">
                      <span class="label">{topic.topic}</span>
                      <wa-button
                        class="btn remove"
                        type="button"
                        onClick={() => handlers.onRemove({ level: "topic", area: area.area, topic: topic.topic })}
                      >
                        {REMOVE}
                      </wa-button>
                      <ul>
                        {topic.concepts.map((concept) => (
                          <li key={`concept:${concept.id}`} class="concept">
                            <span class="label">{concept.label}</span>
                            <wa-button
                              class="btn remove"
                              type="button"
                              onClick={() =>
                                handlers.onRemove({
                                  level: "concept",
                                  area: area.area,
                                  topic: topic.topic,
                                  conceptId: concept.id,
                                })
                              }
                            >
                              {REMOVE}
                            </wa-button>
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
          <p class="note">{NOTE}</p>
          {props.leftOut !== undefined && props.leftOut > 0 && (
            <p class="status">{leftOutText("secretBlocks", props.leftOut)}</p>
          )}
          {props.addFailed === true && <p class="status error">{ADD_FAILED}</p>}
        </>
      )}
      <wa-button
        class="btn primary add-to-track"
        type="button"
        disabled={props.failed}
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
 * Confirm new topics: one row per area, topic and concept with a Remove button, then the note that
 * the concepts join the track at once, then Add to track and Cancel. Nothing joins the track until
 * Add to track is clicked. Add to track is disabled only when the read failed, so an empty tree still
 * sends the pasted text. A failed read shows "Could not read this source." instead of the tree.
 */
export function renderSourceConfirm(props: SourceConfirmProps, handlers: SourceConfirmHandlers): HTMLElement {
  return mountPreact(SourceConfirm, { props, handlers });
}
