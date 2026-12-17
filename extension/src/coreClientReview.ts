/** Core client helpers for the review screen: the typed `query` of the review reads. */

import type { ReviewConceptFilter, ReviewFilter } from "./coreClientTypes";
import type { Routes } from "./generated/coreApi";

/** The `query` of `GET /v1/review/tree`: `q`, the repeated `state`, and `ids` as a comma list (an empty set sends `ids=`). */
export function reviewQuery(filter: ReviewFilter): Routes["GET /v1/review/tree"]["query"] {
  return {
    q: filter.q,
    state: filter.states,
    ids: filter.ids === undefined ? undefined : filter.ids.join(","),
  };
}

/** The `query` of `GET /v1/review/concepts`: the shared filters plus the list sort and order. */
export function reviewConceptsQuery(filter: ReviewConceptFilter): Routes["GET /v1/review/concepts"]["query"] {
  return { ...reviewQuery(filter), sort: filter.sort, order: filter.order };
}
