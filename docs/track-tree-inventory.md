# Track tree and list items: what exists

Inventory for the track confirmation tree and the list-items read route. Checked against the code at task-1 base. Only the items marked missing are to be built.

## Core

| Item | Where | Exists |
| --- | --- | --- |
| GET list items route | `core/kata_core/api/routes/named_lists.py`, router of the lists | No. The lists router has `GET ""` (`list_all_route`), `GET /concept/{concept_id}` (`lists_of_concept_route`) and no `GET /{list_id}` or `GET /{list_id}/items`. `_out` returns only `id`, `name`, `item_count`. |
| List membership store | `core/kata_core/lists/store.py`, `list_all` | Yes. `ConceptList` carries `concept_ids`; no concept labels or topic data. |
| Ownership check for a list | `named_lists.py`, `remove_concept_route` and `course_from_list_route` (`list_all` filtered by `c.id == list_id`) | Yes. A list is found only among the caller's lists (`ctx.user_id`). A list route returns 404 when the id is not the caller's (`_not_found_list`). |
| Area > topic > concept data for concept ids | `core/kata_core/review/tree.py`, `_places` (concept id to area, topic id, topic label) and `review_tree` | Yes, as a helper used by the review tree. |
| Area > topic tree over HTTP | `core/kata_core/api/routes/review.py`, `review_tree_route` at `GET /tree` | Yes. It filters by the caller's visible concepts (`q`, `state`, `ids`) and returns counts per state, not a list of concepts per source. |
| Concept list over HTTP with names | `review.py`, `review_concepts_route` at `GET /concepts` | Yes, filterable by `ids`. Can serve list items if the list ids are passed. |
| Add source route | `core/kata_core/api/routes/track_goals.py`, `add_source_route` at `POST /{goal_id}/sources` | Yes. Body is `SourceIn` (`kind`, `label`, `body`, `concept_ids`); 422 when a concept is unknown or private, nothing stored. It returns `SourceOut`, which has no concept list. |
| Concepts of a goal | `core/kata_core/planning/goals_store.py`, `goal_concepts` | Yes as a store function, with no caller in `core/kata_core` yet. Each row carries `GoalConcept.source_id`, so the concepts of one source can be filtered from it. |

## Extension

| Item | Where | Exists |
| --- | --- | --- |
| Source confirm tree screen | `extension/src/ui/panel/sourceConfirm.tsx`, `renderSourceConfirm` and `SourceConfirm` | Partly. The screen is flat: `SourceConfirmProps.topics` is a `string[]` of topic labels, `onRemove` takes one index. No area level, no concept level. |
| Source confirm screen wiring | `extension/src/ui/panel/screens.ts`, registry key `source-confirm-tree` | Registered for `routeScreen`. No caller in `extension/src` opens it yet, so it is not wired before concepts join a track. |
| List detail screen | `extension/src/sidepanelCoursesView.ts`, the `state.listScreen` branch of the courses view | Yes, but it never loads items. It passes `concepts: []` and shows the error or empty line from `item_count`; the code comment says no list-items read exists. |
| Opening a list | `extension/src/sidepanelCourse.ts`, `onOpenList` sets `state.listScreen = { name }` | Yes. Only the name is stored; no request is made. |
| Core client call for list items | `extension/src/coreClient*.ts` | Missing. No function calls a list-items route. |
| Add source call from the extension | `extension/src/coreClientTracks.ts`, the `POST` call to `/v1/tracks/{id}/goals/{goal_id}/sources` | Yes. It replies the new source; nothing calls it with a tree confirm step yet. |

## Missing (to build)

1. Core: `GET` route on the lists router that returns the items of one list (concept id, label, topic, area) for the caller, with the same `Caller` and `Conn` dependencies and the same 404 for a list that is not the caller's as the other list routes (`_not_found_list`).
2. Core data: a helper that maps the list's `concept_ids` to area, topic and label. `review/tree.py` `_places` can be reused; the visibility check `concept_visible` applies.
3. Extension: a tree model of area, topic and concept for the confirm screen (the current `topics: string[]` prop is flat), with removal of a branch or one item. Nothing joins a track before confirm.
4. Extension: a client call and background message for the list-items route, then use in the list detail screen in place of `concepts: []`.
5. Extension: wire the tree screen into the flow that adds a source, so the confirm step runs before `POST /{goal_id}/sources`.
6. Tests: core route tests for the list-items route (owner, foreign list, empty list, hidden concept) and extension tests for the tree removal logic and the list detail screen.
