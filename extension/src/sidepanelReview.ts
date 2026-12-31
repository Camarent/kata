/**
 * Review tab handlers: the review rows load and the sort choice. The sort keeps the last sort the core
 * confirmed, so a failed reload restores it, and a late reply for an older click changes nothing.
 * sidepanelHandlers.ts builds them with the panel state and its redraw.
 */

import type { ReviewRow } from "./messages";
import { DEFAULT_REVIEW_SORT, type ReviewSortChoice } from "./coreClientTypes";
import type { PanelState } from "./sidepanelState";
import type { PanelChromeLike } from "./sidepanelBoot";
import type { PanelHandlers } from "./types";
import { applyThenReload } from "./panelApply";

/** The Review tab handlers: load the rows on open and change the sort. */
export function reviewHandlers(deps: {
  api: Pick<PanelChromeLike, "runtime">;
  state: PanelState;
  draw: () => void;
}): Pick<PanelHandlers, "onReview" | "onReviewSort"> {
  const { api, state, draw } = deps;

  /** The last review sort the core confirmed; a failed reload restores it. */
  let confirmedReviewSort: ReviewSortChoice =
    state.reviewSort ?? DEFAULT_REVIEW_SORT;
  /** The sort of the newest click; only its reply may change the panel. */
  let latestReviewSort: ReviewSortChoice = confirmedReviewSort;
  /**
   * Loads the review rows for a sort choice; true when the panel:review reply was ok.
   * The panel changes only while isCurrent() holds when the reply arrives, so a late reply for an older click writes nothing.
   */
  const fetchReview = async (
    choice: ReviewSortChoice,
    isCurrent: () => boolean = () => true,
  ): Promise<boolean> => {
    const reply = await api.runtime.sendMessage({
      type: "panel:review",
      choice,
    });
    if (!isCurrent()) return reply.ok === true;
    if (!reply.ok) {
      // The Library tab shows the load-failed line; leave Settings and exam screens so it is visible.
      state.tab = "review";
      state.settingsPage = null;
      state.examScreen = null;
      state.reviewFailed = true;
      state.status = { kind: "error", reason: "failed" };
      return false;
    }
    state.reviewFailed = false;
    state.review = reply.data as ReviewRow[];
    state.tab = "review";
    return true;
  };

  return {
    async onReview() {
      await fetchReview(state.reviewSort ?? DEFAULT_REVIEW_SORT);
      draw();
    },

    /** The choice shows at once; a failed reload restores the last confirmed sort. */
    onReviewSort(choice: ReviewSortChoice) {
      latestReviewSort = choice;
      return applyThenReload(
        draw,
        () => {
          state.reviewSort = choice;
        },
        async () => {
          const isCurrent = () => choice === latestReviewSort;
          const ok = await fetchReview(choice, isCurrent);
          // A late reply for an older click must not overwrite the newest choice.
          if (ok && isCurrent()) {
            confirmedReviewSort = choice;
            state.reviewSort = choice;
          }
          return ok;
        },
        () => {
          if (choice === latestReviewSort) state.reviewSort = confirmedReviewSort;
        },
      );
    },
  };
}
