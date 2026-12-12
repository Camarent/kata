# Background work audit: what the user waits for, and where it runs

Research note, no code change. Each row names the entry (file and symbol) found by grep in this repo. Times were not measured: "waits" says what the request or view blocks on, read from the code.

Run places: `extension` (browser extension), `core` (FastAPI service and its job runner), `worker` (model worker that takes `core` jobs), `reader` (reader job, run by core through its job kind).

## C1: one row per user action

| Action | User waits for | Entry (file, symbol) | Where the work runs | Recommendation |
|---|---|---|---|---|
| scan | Page classification, then one extract per topic; the panel fills as jobs finish | `extension/src/conceptScan.ts` `runConceptScan`; `extension/src/scanSession.ts` `runScan` | extension (orchestration and polling); worker (`scan.classify`, `scan.extract`) | keep-already-background (`scan.classify`, `scan.extract`) |
| quiz generate | Only the 202 of `POST /quiz/sources`; the questions come later | `core/kata_core/api/routes/quiz.py` `request_source`; `core/kata_core/quiz/job_kinds.py` `fetch_handler` | core job `quiz.fetch`, which queues `quiz.generate` | keep-already-background (`quiz.fetch`, `quiz.generate`) |
| quiz answer | The verdict of one answer | `core/kata_core/api/routes/quiz.py` `post_answer` | core, sync: DB read and one mark write | keep (small sync read and write) |
| mini quiz | The cached question list | `core/kata_core/api/routes/quiz.py` `get_mini_quiz` | core, sync DB read | keep (sync read) |
| summary | The cached summary, or a 202 for a new one | `core/kata_core/api/routes/summary.py` `request_summary` | core: cache read sync; new text queued | keep-already-background (`page.summary`) |
| review sync | The review tree and concept list on open or filter | `core/kata_core/api/routes/review.py` `review_tree_route`, `review_concepts_route` | core, sync DB reads (GET only) | keep (sync read; no job needed) |
| exam check | The 202 of a captured question; the analysis comes later | `core/kata_core/api/routes/exam_mode.py` `post_signal`; `core/kata_core/exam_mode/lane.py` `AnalysisLane` | core lane, worker takes it through `core/kata_core/api/routes/exam_mode_analysis.py` `post_output` | keep-already-background (analysis lane, no job kind) |
| exam result import | The pending result or a 422 for a bad payload | `core/kata_core/api/routes/exams.py` `import_exam`; `core/kata_core/exams/service.py` `import_result` | core, sync in threadpool, no model call | keep (the 422 must reach the user in the same reply) |
| lesson check | The state of each concept: mark or search result | `core/kata_core/api/routes/lesson_check.py` `lesson_check_route`; `core/kata_core/lesson_check/checker.py` `check_lesson` | core, sync: `Retriever.from_config` builds the embedder per request, then one search per unmarked concept | move candidate, not built (see Open questions) |
| course create | The 202 and the job id | `core/kata_core/api/routes/courses.py` `create_course_route`, `queue_course` | core, sync DB write, then `course.generate` in the same transaction | keep-already-background (`course.generate`) |
| course delete | The 204 | `core/kata_core/api/routes/courses.py` `delete_course_route`, `_delete_upstream`; `core/kata_core/learn/client.py` `LearnClient.delete_learn_course` | core, sync: local DB delete, then an HTTP DELETE to the learn platform inside the request | move (see Moved in this stage) |
| course regenerate | The 202 and the job id | `core/kata_core/api/routes/courses.py` `regenerate_course_route`, `regenerate_course` | core, sync DB reads and write, then `course.generate` | keep-already-background (`course.generate`) |
| reader upload | The 202 and the document id | `core/kata_core/api/routes/reader.py` `upload_document` | core, sync body read and DB insert, then `reader.extract` | keep-already-background (`reader.extract`) |
| syllabus import | The parsed syllabus, or a 202 with a job id when structure is missing | `core/kata_core/api/routes/syllabi.py` `create_syllabus_route`; `core/kata_core/planning/syllabus_flow.py` `import_syllabus` | core, sync parse and link in one transaction; `syllabus.extract` when no structure | keep-already-background (`syllabus.extract`) |
| list import | The created topic and marked counts, or a 422 | `core/kata_core/api/routes/importing.py` `import_skill_list`; `core/kata_core/importer/skill_list.py` `import_list` | core, sync in threadpool, no model call | keep (the 422 line error must reach the user in the same reply) |
| jokes | A cached joke, or a 404 when none is cached | `core/kata_core/api/routes/jokes.py` `get_next_joke`; `core/kata_core/jokes/service.py` `request_refill` | core, sync cache read; the refill is `jokes.fetch` | keep (sync cache read; refill already background) |

## C2: Moved in this stage

Criteria: the move needs no product decision and no lossy migration.

- **Course delete upstream call.** `delete_course_route` runs the local delete, then `_delete_upstream` makes the HTTP DELETE through `learn_client` and `LearnClient.delete_learn_course`. The user waits on that network call inside the request. Its failure is only logged (`_delete_upstream`), and the route returns 204 either way, so the user's result does not depend on the call. The stored `learn_course_id` already gives the exact upstream id, so the job needs no new data. No migration. Qualifies: the job runs the same call with the same stored id, and the 204 is unchanged.
- **Other rows.** No other row qualifies. The only other move candidate, lesson check, changes the reply from inline to queued, which is a product decision (see Open questions).

## C3: Open questions

- **Lesson check** (`lesson_check_route`, `check_lesson`). Question for the owner: must the extension get the per-concept state in the same reply? If not, the search moves to a `core` job and the extension polls. Also open: `Retriever.from_config` loads the embedder on each request, so caching it is a separate choice and not part of the move.

## C4: rows already on the job queue

These rows keep their current background path:

- scan classify: `scan.classify` (`SCAN_CLASSIFY_KIND`), run by worker.
- scan extract: `scan.extract` (`SCAN_EXTRACT_KIND`), run by worker.
- quiz fetch: `quiz.fetch` (`QUIZ_FETCH_KIND`), core.
- quiz generate: `quiz.generate` (`QUIZ_GENERATE_KIND`), queued by `fetch_handler`.
- summary: `page.summary` (`PAGE_SUMMARY_KIND`).
- reader extract: `reader.extract` (`READER_EXTRACT_KIND`), queued by `upload_document`.
- syllabus extract: `syllabus.extract` (`SYLLABUS_EXTRACT_KIND`), queued by `create_syllabus_route`.
- exam analysis lane: `AnalysisLane` in `core/kata_core/exam_mode/lane.py`. It has no job kind; it is a lane with its own tickets.
- course generate (create and regenerate): `course.generate` (`COURSE_GENERATE_KIND`).

## Notes on the audit

- "Review sync" is read as the review panel's two GET routes. No separate sync job was found in `core` or `extension`.
- Timings were not measured. The recommendations rest on which code the request blocks on, not on measured latency.
