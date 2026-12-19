import { h, type ComponentChild } from "preact";
import { referenceLabels } from "./conceptTooltipText";
import { ReportWrong, type ReportWrongProps } from "./reportWrong";

export interface ConceptTooltipProps {
  /** The stored short explanation; empty when the concept has none. */
  readonly explanation: string;
  /** Where the explanation came from: a URL or a file path, as the graph scan stored it. */
  readonly sources: readonly string[];
  /** When set, a Report wrong control for this entity is mounted under the references. */
  readonly reportWrong?: ReportWrongProps | undefined;
}

/**
 * A concept's explanation and its references, used by the panel concept rows and the page hover menu.
 * Renders nothing when there is neither text nor a reference and no Report wrong control. Text is passed as Preact children, never as HTML.
 */
export function ConceptTooltip(props: ConceptTooltipProps): ComponentChild {
  const labels = referenceLabels(props.sources);
  if (props.explanation === "" && labels.length === 0 && props.reportWrong === undefined) return null;
  return h(
    "div",
    { class: "concept-tooltip" },
    props.explanation !== "" && h("p", { class: "definition concept-tooltip-text" }, props.explanation),
    labels.length > 0 &&
      h(
        "ul",
        { class: "concept-tooltip-refs" },
        labels.map((label) => h("li", { key: label }, label)),
      ),
    props.reportWrong !== undefined && h(ReportWrong, props.reportWrong),
  );
}
