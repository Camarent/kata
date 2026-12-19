import { Fragment, h, type JSX } from "preact";
import { mountPreact } from "../jsx/mount";
import { TEXT_CONN_DETAIL, TEXT_SUMMARY_PANEL } from "../strings";
import { conceptCountLabel, TOPIC_LIST_HEADING } from "../summaryText";

const [TITLE, PAGE_SUMMARY, , , EMPTY, LOADING, ERROR, BACK, ADD_TOPIC] = TEXT_SUMMARY_PANEL;
/** Offline text: the summary has no offline line of its own, so it reuses the connection line. */
const [, SERVER_DOWN] = TEXT_CONN_DETAIL;

/** Screen state: empty (page not scanned), loading, error, offline, or ready with topics. */
type SummaryPanelStatus = "empty" | "loading" | "error" | "offline" | "ready";

/** One topic of the page with its concept count. */
export interface SummaryTopicView {
  name: string;
  conceptCount: number;
}

/** Props of the summary panel: the state, the topics, and the optional Back and Add-topic actions. */
interface SummaryPanelProps {
  status: SummaryPanelStatus;
  topics: SummaryTopicView[];
  onBack?: () => void;
  onAddTopic?: (topic: string) => void;
}

/** Topic list of the ready state: name, concept count and, when onAddTopic is set, the Add-topic wa-button. */
export function SummaryTopics({
  topics,
  onAddTopic,
}: {
  topics: SummaryTopicView[];
  onAddTopic: ((topic: string) => void) | undefined;
}): JSX.Element {
  return h(
    Fragment,
    null,
    h("h3", null, TOPIC_LIST_HEADING),
    h(
      "ul",
      { class: "rows" },
      topics.map((topic) =>
        h(
          "li",
          { class: "rrow" },
          h("span", { class: "nm clamp2" }, topic.name),
          h("span", { class: "cnt" }, conceptCountLabel(topic.conceptCount)),
          onAddTopic
            ? h(
                "wa-button",
                { class: "btn add-topic", type: "button", onClick: () => onAddTopic(topic.name) },
                ADD_TOPIC,
              )
            : null,
        ),
      ),
    ),
  );
}

function SummaryPanelView(props: SummaryPanelProps): JSX.Element {
  const { status, topics, onBack, onAddTopic } = props;
  let body: JSX.Element;
  if (status === "empty") {
    body = h("p", { class: "empty" }, EMPTY);
  } else if (status === "loading") {
    body = h("p", { class: "loading" }, LOADING);
  } else if (status === "error") {
    body = h("p", { class: "banner err" }, ERROR);
  } else if (status === "offline") {
    body = h("p", { class: "banner warn" }, SERVER_DOWN);
  } else {
    body = h(SummaryTopics, { topics, onAddTopic });
  }
  return h(
    "section",
    { class: "summary-panel" },
    h("h2", null, TITLE),
    onBack ? h("button", { type: "button", class: "btn back", onClick: () => onBack() }, BACK) : null,
    h("h3", null, PAGE_SUMMARY),
    body,
  );
}

/**
 * Knowledge summary: the title, the page text summary heading, then one body per state. Ready shows
 * each topic with its concept count and an Add all concepts of topic button when onAddTopic is present.
 */
export function renderSummaryPanel(props: SummaryPanelProps): HTMLElement {
  return mountPreact(SummaryPanelView, props);
}
