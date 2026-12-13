import type { JSX } from "preact";
import { mountPreact } from "../jsx/mount";
import "../jsx/webAwesomeTags";
import { TEXT_SOURCE_CONFIRM_TREE } from "../strings";
import { selectedConceptIds, type TrackTree, type TrackTreePath } from "../../trackTree";

const [TITLE, NOTE, REMOVE, ADD, CANCEL, FAILED] = TEXT_SOURCE_CONFIRM_TREE;

/** Props of the confirm-new-topics screen: the area > topic > concept tree and whether the read failed. */
export interface SourceConfirmProps {
  tree: TrackTree;
  failed: boolean;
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
        <p class="status error">{FAILED}</p>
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
        </>
      )}
      <wa-button
        class="btn add-to-track"
        type="button"
        disabled={props.failed || selectedConceptIds(props.tree).length === 0}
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
 * Add to track is clicked. Add to track is disabled when no concept is left. A failed read shows
 * "Could not read this source." instead of the tree.
 */
export function renderSourceConfirm(props: SourceConfirmProps, handlers: SourceConfirmHandlers): HTMLElement {
  return mountPreact(SourceConfirm, { props, handlers });
}
