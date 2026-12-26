/**
 * Floating card, summary screen: the knowledge summary of the page (topics and the page
 * text summary). Text comes from TEXT_CARD_SUMMARY.
 */
import { TEXT_CARD_MAIN, TEXT_CARD_SUMMARY } from "../strings";
import type { JSX } from "preact";
import { Btn } from "../jsx/Btn";
import { TOPIC_LIST_HEADING } from "../summaryText";

const [
  TITLE,
  PAGE_TEXT,
  ,
  NEEDS_SCAN,
  LOADING,
  ERROR,
  OPEN_IN_PANEL,
  BACK,
] = TEXT_CARD_SUMMARY;
/** The header cross label, the same as the main card's. */
const COLLAPSE = TEXT_CARD_MAIN[10];

/** Where the summary stands. `ready` carries the page text summary and the topics found. */
export type SummaryStatus =
  | { kind: "needsScan" }
  | { kind: "loading" }
  | { kind: "queued" }
  | { kind: "error" }
  | { kind: "ready"; text: string; topics: string[] };

/** Callbacks of the summary card. */
export interface CardSummaryActions {
  onOpenInPanel(): void;
  onBack(): void;
  /** Closes the card: the same path as the main card's cross. */
  onCollapse(): void;
}

/** The summary card as a Preact component. */
export function CardSummary({ status, actions }: { status: SummaryStatus; actions: CardSummaryActions }): JSX.Element {
  let body: JSX.Element;
  if (status.kind === "needsScan") body = <p class="needs-scan">{NEEDS_SCAN}</p>;
  else if (status.kind === "loading") body = <p class="loading">{LOADING}</p>;
  else if (status.kind === "queued") body = <p class="queued">{LOADING}</p>;
  else if (status.kind === "error") body = <p class="error">{ERROR}</p>;
  else {
    body = (
      <>
        <h3>{PAGE_TEXT}</h3>
        <p class="page-text">{status.text}</p>
        {status.topics.length > 0 ? (
          <>
            <h3>{TOPIC_LIST_HEADING}</h3>
            <ul class="topics">
              {status.topics.map((topic) => (
                <li>{topic}</li>
              ))}
            </ul>
          </>
        ) : null}
      </>
    );
  }
  return (
    <div class="card card-summary">
      <div class="card-head">
        <h2>{TITLE}</h2>
        <button type="button" class="x" aria-label={COLLAPSE} onClick={() => actions.onCollapse()}>
          ×
        </button>
      </div>
      {body}
      <Btn label={OPEN_IN_PANEL} onClick={actions.onOpenInPanel} cls="open-in-panel" />
      <Btn label={BACK} onClick={actions.onBack} cls="back" />
    </div>
  );
}
