import type { GraphConceptOut, GraphTopicOut } from "../../coreClient";
import type { Schemas } from "../../generated/coreApi";
import type { SortKey, SortOrder } from "../sortControl";
import type { ReportSend } from "../reportWrong";

type GraphMentionOut = Schemas["GraphMentionOut"];
type GraphPointOut = Schemas["GraphPointOut"];

/**
 * Opens the list picker in `body` for `conceptIds`. A pick adds them to the list and calls `onAdded` with the list
 * name, then `close`; Cancel calls `close` only.
 */
export interface GraphListActions {
  pickList: (
    body: HTMLElement,
    conceptIds: number[],
    close: () => void,
    onAdded: (listName: string) => void,
  ) => void;
}

/** The graph the view shows: the topic tree, the concepts with their contexts, the page's points and the mentions. */
export interface GraphViewData {
  /** The counts line, Add to list on each row and Learn the N new; unset in exam mode, which shows none of them. */
  listActions?: GraphListActions | undefined;
  topics: GraphTopicOut[];
  /** The page's concepts; a row reads its points on first expand through readConcept. */
  concepts: GraphConceptOut[];
  /** The page's own points (the claims the page makes), listed after the concepts. */
  points: GraphPointOut[];
  mentions: GraphMentionOut[];
  /** Mark state by concept id; a concept with no entry is New. */
  conceptStates?: ReadonlyMap<number, string> | undefined;
  /** Definition by concept id; a concept with no entry shows none. */
  definitions?: ReadonlyMap<number, string> | undefined;
  /** Concept sort: relevance (New, Learning, Known, then name), name, or topic (rows under topic headings). Unset means relevance. */
  sort?: SortKey | undefined;
  /** Sort direction; unset means direct. */
  order?: SortOrder | undefined;
  /** Reads one concept's points on its first expand; unset means the rows show no points. */
  readConcept?: ((conceptId: number) => Promise<GraphConceptOut>) | undefined;
  /** Sends a Report wrong for a concept; unset means the expanded rows carry no control. */
  reportWrong?: ReportSend | undefined;
}
