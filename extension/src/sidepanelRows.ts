import { CoreHttpError, type CoreClient, type GraphTopicOut } from "./coreClient";
import type { ScanPageInfo } from "./messages";
import type { PanelChromeLike } from "./sidepanelBoot";
import type { PanelState } from "./sidepanelState";

/** The core calls the stored page rows are read through. */
export type RowsClient = Pick<CoreClient, "graphPage" | "graphTopics" | "listConceptMarks" | "getPageMarks">;

/** Outcome of one stored-rows load: rows loaded, the load failed (the rows shown stay), or nothing was read. */
export type RowLoadResult = "loaded" | "failed" | "skipped";

/** The concept marks and definitions the page rows show, keyed by concept id. */
export interface PageStates {
  /** Mark state by concept id; a concept with no entry is New. */
  conceptStates: ReadonlyMap<number, string>;
  /** Definition by concept id, from the page's stored blocks; empty when the page has none. */
  definitions: ReadonlyMap<number, string>;
}

/** Reads the caller's concept marks and the page's definitions. A failed read throws, so the caller keeps what it shows. */
export async function readPageStates(client: RowsClient, pageKey: string): Promise<PageStates> {
  const [marks, page] = await Promise.all([client.listConceptMarks(), client.getPageMarks(pageKey)]);
  const definitions = (page?.blocks ?? []).flatMap((block) =>
    block.concepts.map((concept): [number, string] => [concept.concept_id, concept.definition]),
  );
  return {
    conceptStates: new Map(marks.map((mark): [number, string] => [mark.concept_id, mark.state])),
    definitions: new Map(definitions),
  };
}

/**
 * The concept states a stored-rows load lands with. `before` is the map when the load began; `current` is the
 * map at landing. A write accepted meanwhile replaces the map, so each state that differs from `before` is kept
 * over the loaded one. No map at landing (a scan reset it) keeps the loaded states.
 */
export function keepAcceptedStates(
  loaded: ReadonlyMap<number, string>,
  before: ReadonlyMap<number, string> | undefined,
  current: ReadonlyMap<number, string> | undefined,
): ReadonlyMap<number, string> {
  if (current === undefined || current === before) return loaded;
  const kept = new Map(loaded);
  for (const [conceptId, mark] of current) {
    if (before?.get(conceptId) !== mark) kept.set(conceptId, mark);
  }
  return kept;
}

/** The coalescing row loader of one panel: at most one load in flight and one more waiting. */
export interface RowLoader {
  /**
   * Queues one row load through the coalescing loader: one load in flight and at most one more waiting.
   * The returned promise resolves with the result of a load that covers this request.
   */
  queue(): Promise<RowLoadResult>;
  /** The waiting load, else the load in flight; null when no row load is pending. */
  pending(): Promise<RowLoadResult> | null;
}

/** True when the reply data carries the active page's fields. */
export function isScanPageInfo(data: unknown): data is ScanPageInfo {
  if (typeof data !== "object" || data === null) return false;
  const page = data as Partial<ScanPageInfo>;
  return (
    typeof page.pageKey === "string" &&
    typeof page.url === "string" &&
    typeof page.title === "string" &&
    typeof page.text === "string"
  );
}

/** Builds the row loader of one panel over its state; `graph` absent means no row is ever read. */
export function createRowLoader(deps: {
  api: Pick<PanelChromeLike, "runtime">;
  state: PanelState;
  draw: () => void;
  graph: { client: () => RowsClient | null } | undefined;
  /** True while exam mode hides the stored rows: no row load runs. */
  examOn: () => boolean;
  /** Called after a load that shows a page with concepts, before the redraw. */
  onConcepts?: () => Promise<void>;
}): RowLoader {
  const { api, state, draw, graph, examOn, onConcepts } = deps;

  /** One row load in flight; null when none runs. */
  let rowsInFlight: Promise<RowLoadResult> | null = null;
  /** The single waiting row load behind the in-flight one; null when none waits. */
  let rowsWaiting: Promise<RowLoadResult> | null = null;

  /**
   * Reads the stored page rows (the page's graph view and the topic tree) once. A load of an older scan (a
   * newer strip opened meanwhile) changes nothing. Exam mode reads nothing. A failed load keeps the rows
   * already shown.
   */
  const loadPageRows = async (): Promise<RowLoadResult> => {
    if (graph === undefined || examOn()) return "skipped";
    const strip = state.stripRun;
    const statesBefore = state.conceptStates;
    let client: RowsClient | null = null;
    try {
      client = graph.client();
    } catch {
      return "failed";
    }
    if (client === null) return "skipped";
    let pageKey: string | null = null;
    try {
      const reply = await api.runtime.sendMessage({ type: "panel:scanPage" });
      // A refused page read fails the load; a reply without page fields means no page is known, which is no failure.
      if (!reply.ok) return "failed";
      pageKey = isScanPageInfo(reply.data) ? reply.data.pageKey : null;
    } catch {
      return "failed";
    }
    if (strip !== state.stripRun || examOn()) return "skipped";
    if (pageKey === null) return "skipped";
    try {
      const topics = client.graphTopics().catch(() => [] as GraphTopicOut[]);
      // A page with no stored graph answers 404 and loads as no concepts, as readStoredGraph reads it.
      const graphPage = await client.graphPage(pageKey).catch((err: unknown) => {
        if (err instanceof CoreHttpError && err.status === 404) return null;
        throw err;
      });
      const graphTopics = await topics;
      // A failed marks read throws here: the rows and states already shown stay.
      const states = await readPageStates(client, pageKey);
      if (strip !== state.stripRun || examOn()) return "skipped";
      if (graphPage === null) {
        state.graph = null;
        state.graphTopics = [];
      } else {
        state.graph = graphPage;
        state.graphTopics = graphTopics;
      }
      state.conceptStates = keepAcceptedStates(
        states.conceptStates,
        statesBefore,
        state.conceptStates,
      );
      state.definitions = states.definitions;
      // A failed save leaves the rows loaded: it is logged, not reported as a failed load.
      if (graphPage !== null && graphPage.concepts.length > 0) {
        await onConcepts?.().catch((err: unknown) => console.error(err));
      }
      draw();
      return "loaded";
    } catch {
      return "failed";
    }
  };

  /** Starts one row load and records it as the in-flight one. */
  const startRowLoad = (): Promise<RowLoadResult> => {
    const load = loadPageRows().finally(() => {
      if (rowsInFlight === load) rowsInFlight = null;
    });
    rowsInFlight = load;
    return load;
  };

  const queue = (): Promise<RowLoadResult> => {
    if (rowsInFlight === null) return startRowLoad();
    if (rowsWaiting === null) {
      let settle!: (result: RowLoadResult) => void;
      const waiting = new Promise<RowLoadResult>((resolve) => {
        settle = resolve;
      });
      rowsWaiting = waiting;
      void rowsInFlight.then(() => {
        rowsWaiting = null;
        void startRowLoad().then(settle, () => settle("failed"));
      });
    }
    return rowsWaiting;
  };

  return { queue, pending: () => rowsWaiting ?? rowsInFlight };
}
