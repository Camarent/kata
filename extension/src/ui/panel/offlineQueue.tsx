import type { JSX } from "preact";
import type { ConceptMark } from "../../coreClientTypes";
import type { PanelHandlers } from "../../types";
import { mountPreact } from "../jsx/mount";
import { TEXT_OFFLINE_QUEUE } from "../strings";

const [TITLE, EMPTY, NOT_SYNCED, SYNCED, KEPT_NOTE, WINS_NOTE, RETRY_NOW, BACK] = TEXT_OFFLINE_QUEUE;

/** One mark on the queue screen: its concept label, state, time text and whether the core has it. */
export interface QueuedMarkView {
  label: string;
  state: ConceptMark["state"];
  time: string;
  synced: boolean;
}

/** Props of the offline-queue screen: the marks in send order. */
export interface OfflineQueueProps {
  marks: QueuedMarkView[];
}

type OfflineQueueViewProps = OfflineQueueProps & { handlers: PanelHandlers };

/** Queue screen body: the mark rows or the empty line, the two notes, then Retry now and Back when wired. */
function OfflineQueueView({ marks, handlers }: OfflineQueueViewProps): JSX.Element {
  return (
    <section class="offline-queue">
      <h2>{TITLE}</h2>
      {marks.length === 0 ? (
        <p class="empty">{EMPTY}</p>
      ) : (
        <ul>
          {marks.map((mark, index) => (
            <li key={index} class="queued-mark">
              <span class="label">{mark.label}</span>
              <span class="state">{mark.state}</span>
              <span class="time">{mark.time}</span>
              <wa-badge class="badge">{mark.synced ? SYNCED : NOT_SYNCED}</wa-badge>
            </li>
          ))}
        </ul>
      )}
      <p class="note">{KEPT_NOTE}</p>
      <p class="note">{WINS_NOTE}</p>
      {handlers.onRetry !== undefined && (
        <wa-button type="button" class="btn retry-now" onClick={() => void handlers.onRetry?.()}>
          {RETRY_NOW}
        </wa-button>
      )}
      {handlers.onCloseQueue !== undefined && (
        <wa-button type="button" class="btn back" onClick={() => handlers.onCloseQueue?.()}>
          {BACK}
        </wa-button>
      )}
    </section>
  );
}

/**
 * Not synced marks: "Nothing waiting to sync." when the queue is empty, else one row per mark with
 * its Not synced or Synced badge. Retry now and Back appear when their handler is present.
 */
export function renderOfflineQueue(props: OfflineQueueProps, handlers: PanelHandlers): HTMLElement {
  return mountPreact(OfflineQueueView, { marks: props.marks, handlers });
}
