# API route table: facts the openapi schema does not carry

Scope: the route table in docs/api.md (120 rows; row total from Grep on the table rows) compared with the committed docs/openapi.json (131 operations). Read only: neither file is edited.

How the check ran: each table row is matched to its operation by METHOD and route. A fact is missing when the operation does not carry it. Homes: auth goes to security; feature flag goes to x-kata-feature; an error status with its condition goes to responses=; semantics go to description; headers (ETag, If-Match, Content-Type, Content-Length) have no schema home named here, so they go to shape-free prose. The openapi has no security on any operation and no x-kata-feature on any operation. Error statuses count as carried only when the response has a description other than the FastAPI default (422 always counts as missing). Semantics are checked by keyword only: a keyword the row uses and the description lacks is listed.

## Rows

- `GET /auth/me`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 401 user no longer exists.
- `GET /v1/oidc/extension-settings`: error→responses=: 503 extension sign-in is not configured when [oidc] issuer or extension_client_id is empty.
- `GET /topics`: auth→security: bearer (dep current_user); openapi has no security.
- `POST /topics`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 422 on empty fields.
- `POST /topics/{topic_id}/aliases`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 topic not found.
- `POST /import`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 422 bad line or body not UTF-8; semantics→description: nothing changes not in description.
- `POST /jobs`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 422 a modelhost.* kind whose payload its allow-list refuses ([core/kata_core/api/routes/jobs.py](../../core/kata_core/api/routes/jobs.py)); semantics→description: nothing queued not in description.
- `GET /jobs/next`: auth→security: bearer (dep machine_or_user("jobs.pull")); openapi has no security; semantics→description: nothing queued, repeat not in description.
- `POST /jobs/{job_id}/result`: auth→security: bearer (dep machine_or_user("jobs.result")); openapi has no security; error→responses=: 404 job not found or not leased by the caller.
- `POST /jobs/{job_id}/fail`: auth→security: bearer (dep machine_or_user("jobs.fail")); openapi has no security; error→responses=: 404 job not found or not leased by the caller | 422 an unknown error code, more than 8 detail entries, a bad provider or an outcome outside FailureOutcome; semantics→description: at most not in description.
- `POST /jobs/{job_id}/output`: auth→security: bearer (dep machine_or_user("jobs.output")); openapi has no security; error→responses=: 404 job not found or not leased by the caller | 413 output above [jobs] max_output_bytes | 422 the job kind has no output hook (nothing stored); semantics→description: nothing stored not in description.
- `GET /jobs/{job_id}/usage`: auth→security: bearer (machine token, or an interactive token of the job's owner); lease_expires_at optional, the lease the caller holds (dep machine_or_user("jobs.output")); openapi has no security; error→responses=: 404 job not found, not leased, lease mismatch, or an interactive caller who does not own it.
- `POST /jobs/{job_id}/usage`: auth→security: bearer (same callers as the GET) (dep machine_or_user("jobs.output")); openapi has no security; error→responses=: 404 same as the GET | 422 negative or non-integer micro_usd.
- `GET /jobs/{job_id}/document/file`: auth→security: bearer (machine token with jobs.output, or an interactive token of the job's owner); lease_expires_at optional (dep machine_or_user("jobs.output")); openapi has no security; error→responses=: 404 job not found, not leased, lease mismatch, not the caller's, or the job has no document or it is gone.
- `GET /jobs/{job_id}`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 job not found.
- `POST /relay/calls`: auth→security: machine token only (dep machine_only()); openapi has no security; error→responses=: 413 request over [relay] max_request_bytes.
- `GET /relay/calls/{job_id}`: auth→security: machine token only (dep machine_only()); openapi has no security; error→responses=: 404 call not found for that user.
- `GET /relay/presence`: auth→security: machine token only (dep machine_only()); openapi has no security.
- `GET /relay/next`: auth→security: user token only (dep current_user); openapi has no security; error→responses=: 400 without format=2, with a message to update the add-on | 422 target missing, or target with kind.
- `POST /relay/{job_id}/result`: auth→security: user token only (dep current_user); openapi has no security; error→responses=: 400 a body with the removed answer string, with a message to update the add-on | 413 answer over [relay] max_answer_bytes | 409 call not leased to the caller under that lease, or already answered | 422 no result key; semantics→description: recorded not in description.
- `POST /relay/{job_id}/fail`: auth→security: user token only (dep current_user); openapi has no security; error→responses=: 409 call not leased to the caller under that lease | 422 reason outside that list.
- `POST /v1/courses`: auth→security: bearer, trainer feature (dep current_user); openapi has no security; feature→x-kata-feature: trainer (require_feature in deps.py, courses.py router); error→responses=: 409 course_limit at [trainer] max_courses_per_user (any status counts) | 409 course_name_taken for a title the user already has (case, spaces and ends ignored) | 422 course_title_empty for an empty or whitespace title | 422 the gap rule finds nothing to study, or a named concept is not visible to the caller; semantics→description: ignored not in description.
- `GET /v1/courses`: auth→security: bearer, trainer feature (dep current_user); openapi has no security; feature→x-kata-feature: trainer (require_feature in deps.py, courses.py router); error→responses=: 422 limit outside 1..100.
- `GET /v1/courses/{course_id}`: auth→security: bearer, trainer feature (dep current_user); openapi has no security; feature→x-kata-feature: trainer (require_feature in deps.py, courses.py router); error→responses=: 404 course not found or not the caller's.
- `DELETE /v1/courses/{course_id}`: auth→security: bearer, trainer feature (dep current_user); openapi has no security; feature→x-kata-feature: trainer (require_feature in deps.py, courses.py router); error→responses=: 404 course not found or not the caller's.
- `GET /v1/courses/{course_id}/regenerate-preview`: auth→security: bearer, trainer feature (dep current_user); openapi has no security; feature→x-kata-feature: trainer (require_feature in deps.py, courses.py router); error→responses=: 404 course not found or not the caller's; semantics→description: dropped not in description.
- `POST /v1/courses/{course_id}/regenerate`: auth→security: bearer, trainer feature (dep current_user); openapi has no security; feature→x-kata-feature: trainer (require_feature in deps.py, courses.py router); error→responses=: 404 course not found or not the caller's | 409 course_busy while queued, generating or building | 422 nothing_to_study when no concept is left.
- `POST /v1/lists`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 409 list name already taken | 422 blank name.
- `GET /v1/lists`: auth→security: bearer (dep current_user); openapi has no security.
- `GET /v1/lists/concept/{concept_id}`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 concept not visible to the caller.
- `PATCH /v1/lists/{list_id}`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 list not found or not the caller's | 409 name taken | 422 blank name.
- `DELETE /v1/lists/{list_id}`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 list not found or not the caller's; semantics→description: deletes not in description.
- `POST /v1/lists/{list_id}/concepts`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 list not found or not the caller's | 422 a concept is unknown or not visible (nothing added); semantics→description: at least not in description.
- `POST /v1/lists/{list_id}/topics/{topic_id}`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 list or topic not found or not the caller's.
- `DELETE /v1/lists/{list_id}/concepts/{concept_id}`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 concept not in the list, or list not the caller's.
- `POST /v1/lists/{list_id}/course`: auth→security: bearer, trainer feature (dep current_user); openapi has no security; error→responses=: 404 list not found or not the caller's | 422 list has no concepts, a concept is not visible, or the title is empty.
- `POST /v1/tracks/{track_id}/goals`: auth→security: bearer, planning feature (dep current_user); openapi has no security; feature→x-kata-feature: planning (require_feature in deps.py, track_goals.py router); error→responses=: 404 track not found or not the caller's.
- `GET /v1/tracks/{track_id}/goals`: auth→security: bearer, planning feature (dep current_user); openapi has no security; feature→x-kata-feature: planning (require_feature in deps.py, track_goals.py router); error→responses=: 404 track not found or not the caller's.
- `GET /v1/tracks/goals`: auth→security: bearer, planning feature (dep current_user); openapi has no security; feature→x-kata-feature: planning (require_feature in deps.py, track_goals_batch.py router); error→responses=: 422 non-integer or out-of-range id, or more than 50 ids; semantics→description: at most not in description.
- `DELETE /v1/tracks/{track_id}/goals/{goal_id}`: auth→security: bearer, planning feature (dep current_user); openapi has no security; feature→x-kata-feature: planning (require_feature in deps.py, track_goals.py router); error→responses=: 404 goal not on the track or not the caller's; semantics→description: deletes not in description.
- `GET /v1/tracks/{track_id}/goals/{goal_id}/sources`: auth→security: bearer, planning feature (dep current_user); openapi has no security; feature→x-kata-feature: planning (require_feature in deps.py, track_goals.py router); error→responses=: 404 goal not on the track.
- `POST /v1/tracks/{track_id}/goals/{goal_id}/sources`: auth→security: bearer, planning feature (dep current_user); openapi has no security; feature→x-kata-feature: planning (require_feature in deps.py, track_goals.py router); error→responses=: 404 goal not on the track | 422 unknown or private concept.
- `DELETE /v1/tracks/{track_id}/goals/{goal_id}/concepts/{concept_id}`: auth→security: bearer, planning feature (dep current_user); openapi has no security; feature→x-kata-feature: planning (require_feature in deps.py, track_goals.py router); error→responses=: 404 goal not on the track.
- `POST /v1/tracks/{track_id}/goals/{goal_id}/list`: auth→security: bearer, planning feature (dep current_user); openapi has no security; feature→x-kata-feature: planning (require_feature in deps.py, track_goals.py router); error→responses=: 404 goal not on the track | 409 name taken | 422 blank name.
- `POST /v1/tracks/{track_id}/source-reads`: auth→security: bearer, planning feature (dep current_user); openapi has no security; feature→x-kata-feature: planning (require_feature in deps.py, track_source_reads.py router); error→responses=: 404 track not found or not the caller's | 413 body over 30000 characters | 422 body blank. Nothing is queued on a refusal; semantics→description: at most not in description.
- `GET /v1/courses/{course_id}/progress`: auth→security: bearer, trainer feature (dep current_user); openapi has no security; feature→x-kata-feature: trainer (require_feature in deps.py, course_progress.py router); error→responses=: 404 course not found or not the caller's; header→prose: ETag (no schema home in the operation).
- `PUT /v1/courses/{course_id}/progress`: auth→security: bearer, trainer feature; If-Match: "<revision>" required (dep current_user); openapi has no security; feature→x-kata-feature: trainer (require_feature in deps.py, course_progress.py router); error→responses=: 428 no If-Match | 400 If-Match not a revision number or body malformed | 413 above [trainer] max_progress_bytes | 412 revision mismatch, body {"revision", "doc"} holds the current document | 409 course not ready | 404 course not found or not the caller's; header→prose: ETag, If-Match (no schema home in the operation).
- `PATCH /v1/courses/{course_id}/progress`: auth→security: bearer, trainer feature; If-Match: "<revision>" required (dep current_user); openapi has no security; feature→x-kata-feature: trainer (require_feature in deps.py, course_progress.py router); error→responses=: 412 also when no document is stored yet, body {"revision": 0, "doc": null}: PUT first; header→prose: ETag, If-Match (no schema home in the operation).
- `POST /v1/syllabi`: auth→security: bearer, syllabus feature (dep current_user); openapi has no security; feature→x-kata-feature: syllabus (require_feature in deps.py, syllabi.py router); error→responses=: 413 text over [syllabus] max_bytes | 422 blank text or parse error; semantics→description: queues not in description.
- `GET /v1/syllabi`: auth→security: bearer, syllabus feature (dep current_user); openapi has no security; feature→x-kata-feature: syllabus (require_feature in deps.py, syllabi.py router); error→responses=: 422 limit outside 1..100.
- `GET /v1/syllabi/{syllabus_id}`: auth→security: bearer, syllabus feature (dep current_user); openapi has no security; feature→x-kata-feature: syllabus (require_feature in deps.py, syllabi.py router); error→responses=: 404 syllabus not found or not the caller's.
- `DELETE /v1/syllabi/{syllabus_id}`: auth→security: bearer, syllabus feature (dep current_user); openapi has no security; feature→x-kata-feature: syllabus (require_feature in deps.py, syllabi.py router); error→responses=: 404 syllabus not found or not the caller's.
- `POST /v1/tracks`: auth→security: bearer, planning feature (dep current_user); openapi has no security; feature→x-kata-feature: planning (require_feature in deps.py, tracks.py router); error→responses=: 422 invalid body, or an item module_id not in the caller's syllabus.
- `GET /v1/tracks`: auth→security: bearer, planning feature (dep current_user); openapi has no security; feature→x-kata-feature: planning (require_feature in deps.py, tracks.py router); error→responses=: 422 limit outside 1..100.
- `GET /v1/tracks/{track_id}`: auth→security: bearer, planning feature (dep current_user); openapi has no security; feature→x-kata-feature: planning (require_feature in deps.py, tracks.py router); error→responses=: 404 track not found or not the caller's.
- `PATCH /v1/tracks/{track_id}`: auth→security: bearer, planning feature (dep current_user); openapi has no security; feature→x-kata-feature: planning (require_feature in deps.py, tracks.py router); error→responses=: 404 track not found or not the caller's | 422 invalid body or foreign module; semantics→description: dropped not in description.
- `DELETE /v1/tracks/{track_id}`: auth→security: bearer, planning feature (dep current_user); openapi has no security; feature→x-kata-feature: planning (require_feature in deps.py, tracks.py router); error→responses=: 404 track not found or not the caller's; semantics→description: deletes not in description.
- `POST /v1/tracks/{track_id}/decision-points`: auth→security: bearer, planning feature (dep current_user); openapi has no security; feature→x-kata-feature: planning (require_feature in deps.py, tracks.py router); error→responses=: 404 track not found or not the caller's | 422 invalid body; semantics→description: journal not in description.
- `POST /v1/decision-points/{point_id}/decide`: auth→security: bearer, planning feature (dep current_user); openapi has no security; feature→x-kata-feature: planning (require_feature in deps.py, tracks.py router); error→responses=: 404 point missing, not the caller's, already decided, or a switch target that is not the caller's track | 422 unknown choice.
- `GET /v1/plan/budget`: auth→security: bearer, planning feature (dep current_user); openapi has no security; feature→x-kata-feature: planning (require_feature in deps.py, plan.py router).
- `PUT /v1/plan/budget`: auth→security: bearer, planning feature (dep current_user); openapi has no security; feature→x-kata-feature: planning (require_feature in deps.py, plan.py router); error→responses=: 422 negative or non-integer minutes.
- `GET /v1/plan`: auth→security: bearer, planning feature (dep current_user); openapi has no security; feature→x-kata-feature: planning (require_feature in deps.py, plan.py router); semantics→description: journal not in description.
- `GET /marks`: auth→security: bearer (dep current_user); openapi has no security.
- `PUT /marks/{topic_id}`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 topic not found.
- `DELETE /marks/{topic_id}`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 mark not found.
- `POST /concepts`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 topic not found.
- `GET /concepts/marks`: auth→security: bearer (dep current_user); openapi has no security.
- `PUT /concepts/{concept_id}/mark`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 concept not found | 422 unknown state.
- `DELETE /concepts/{concept_id}/mark`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 mark not found.
- `GET /concepts/sorted`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 422 unknown sort or order; semantics→description: ignored not in description.
- `POST /concepts/block-state`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 a concept is not visible to the caller | 422 empty list; semantics→description: at least not in description.
- `POST /concepts/{concept_id}/viewed`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 concept not found; semantics→description: stamps not in description.
- `POST /concepts/{concept_id}/aliases`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 concept not found | 409 alias already exists; semantics→description: at least not in description.
- `GET /concepts/{concept_id}/aliases`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 concept not found.
- `PUT /concepts/{concept_id}/definition`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 concept not found.
- `GET /concepts/ignored`: auth→security: bearer (dep current_user); openapi has no security.
- `PUT /concepts/{concept_id}/ignore`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 concept not found.
- `DELETE /concepts/{concept_id}/ignore`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 concept not ignored; semantics→description: ignored not in description.
- `DELETE /concepts/{concept_id}`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 concept not found | 403 shared concept; semantics→description: removes not in description.
- `GET /v1/review/tree`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 422 ids not a comma list of integers; semantics→description: repeat not in description.
- `GET /v1/learn/courses/{course}/topic-stats`: auth→security: bearer (interactive user; a machine token gets 403) (dep current_user); openapi has no security; error→responses=: 404 learn integration off ([learn_api] base_url empty), user has no learn identity, or learn course not found | 504 learn platform did not answer | 502 other learn failure or a bad payload shape.
- `GET /v1/review/concepts`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 422 bad sort, order or ids.
- `GET /scan/classification`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 no classification for the page, or its topic is not visible.
- `POST /scan/choice`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 topic or concept not visible | 422 concept not in the topic; semantics→description: remembers not in description.
- `POST /scan/reassign`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 topic or concept not found | 422 concept not in the topic; semantics→description: unchanged, remembers, teaches not in description.
- `GET /scan/overview`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 topic not found or not visible; semantics→description: ignored not in description.
- `POST /lesson-check`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 a concept is not visible to the caller (nothing partial) | 422 empty or non-integer list; semantics→description: at least, partial not in description.
- `POST /summary`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 413 text above [summary] max_text_chars | 422 text holds a prompt marker; semantics→description: at least not in description.
- `GET /summary`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 no summary cached for the pair.
- `GET /jokes/next`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 jokes disabled when [jokes] enabled is false | 404 no joke cached when the cache is empty (the refill still runs); semantics→description: queues not in description.
- `GET /jokes/sources`: auth→security: bearer (dep current_user); openapi has no security.
- `POST /reader/documents`: auth→security: bearer; body is the raw file, Content-Type application/pdf, image/png, image/jpeg or image/webp (dep current_user); openapi has no security; error→responses=: 409 reader_disabled while [reader] enabled is off (checked before the body is read) | 415 other type | 413 body above [reader] max_file_bytes | 400 magic bytes do not match the type. A refusal stores nothing; header→prose: Content-Type (no schema home in the operation); semantics→description: queues not in description.
- `GET /reader/documents/{document_id}`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 document not found or not the caller's.
- `GET /reader/documents/{document_id}/file`: auth→security: bearer (the worker uses it to fetch the bytes) (dep current_user); openapi has no security; error→responses=: 404 document not found, not the caller's, or its content already removed.
- `POST /usage`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 422 negative or non-integer micro_usd.
- `GET /usage`: auth→security: bearer (dep current_user); openapi has no security.
- `GET /v1/journal`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 422 limit outside 1..200; semantics→description: newest first not in description.
- `POST /v1/events`: auth→security: bearer (dep machine_or_user("events.ingest")); openapi has no security; error→responses=: 422 more than 100 events or body not in that shape; semantics→description: at most not in description.
- `GET /v1/messages`: auth→security: bearer (dep current_user); openapi has no security; semantics→description: at most not in description.
- `GET /v1/health/deep`: error→responses=: 503 {"status": "fail", "failed": [...], "checks"} when the database is unreachable or migrations are pending.
- `GET /capabilities`: no operation (not a core route: served by the model host info service); no fact checked.
- `POST /mcp`: auth→security: bearer, mcp scope (dep current_user); openapi has no security; error→responses=: 401 missing, invalid or revoked token, or an api token.
- `POST /exam-mode/sessions`: auth→security: bearer (dep current_user); openapi has no security.
- `GET /exam-mode/sessions/{session_id}`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 another user's id or an unknown id.
- `POST /exam-mode/sessions/{session_id}/end`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 another user's id or an unknown id.
- `POST /exam-mode/sessions/{session_id}/result`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 another user's id or an unknown id | 422 score over the cap.
- `POST /exam-mode/sessions/{session_id}/signals`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 another user's id or an unknown id | 409 session ended | 422 question over max_question_chars | 503 lane full (row failed); semantics→description: at most not in description.
- `GET /exam-mode/analysis/next`: auth→security: bearer (dep machine_or_user("exam.analysis.next")); openapi has no security.
- `POST /exam-mode/analysis/{ticket}/output`: auth→security: bearer (dep machine_or_user("exam.analysis.output")); openapi has no security; error→responses=: 422 a bad body (the signal is failed and the item is dropped); semantics→description: dropped not in description.
- `POST /exam-mode/analysis/{ticket}/fail`: auth→security: bearer (dep machine_or_user("exam.analysis.fail")); openapi has no security.
- `GET /exam-mode/analysis/{ticket}/usage`: auth→security: bearer (dep machine_or_user("exam.analysis.output")); openapi has no security.
- `POST /exam-mode/analysis/{ticket}/usage`: auth→security: bearer (dep machine_or_user("exam.analysis.output")); openapi has no security; error→responses=: 422 negative or non-integer micro_usd.
- `GET /exam-mode/sessions/{session_id}/proposals`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 another user's id or an unknown id | 409 session still open (a lazily idle session ends first).
- `POST /exam-mode/sessions/{session_id}/proposals/confirm`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 another user's id or an unknown id | 409 session still open | 422 a name proposal without topic_id.
- `POST /exam-mode/sessions/{session_id}/proposals/dismiss`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 another user's id or an unknown id | 409 session still open.
- `GET /exam-mode/rules`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 503 {"detail": "exam rules unavailable"} when the file cannot be read or fails its checks.
- `POST /exam-mode/sessions/{session_id}/pages`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 another user's id or an unknown id | 409 session ended | 413 page over max_page_chars | 503 lane full; semantics→description: nothing queued, at most not in description.
- `POST /exam-mode/import`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 413 file over the cap, by Content-Length or as streamed | 422 body not UTF-8 | 503 preview store or lane full; header→prose: Content-Length (no schema home in the operation); semantics→description: at most not in description.
- `GET /exam-mode/import/{ticket}`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 another user's ticket or an unknown one | 410 preview past preview_ttl_seconds.
- `POST /exam-mode/import/{ticket}/confirm`: auth→security: bearer (dep current_user); openapi has no security; error→responses=: 404 another user's ticket or an unknown one | 409 preview pending, or an exam session is open | 410 preview expired | 422 positions empty, repeated or outside the preview.

## Guards

Feature flags. Guard callable: require_feature(name) in core/kata_core/api/deps.py (symbol require_feature). It returns a check that answers 404 with the detail feature disabled: <name> when [<name>] enabled is off.

- trainer: router-level in courses.py (router prefix /v1/courses) and in course_progress.py (router prefix /v1/courses); route-level on POST /v1/lists/{list_id}/course in named_lists.py.
- planning: router-level in plan.py (/v1/plan), tracks.py (/v1/tracks and /v1/decision-points), track_goals.py (/v1/tracks/{track_id}/goals), track_goals_batch.py (GET /v1/tracks/goals) and track_source_reads.py (/v1/tracks/{track_id}/source-reads).
- syllabus: router-level in syllabi.py (/v1/syllabi).

Routes whose auth dependency is not current_user, or that have none. Checked by the dependency each module imports and uses (module grep), not by reading every signature.

- none (no dependency): GET /v1/health/deep, GET /v1/oidc/extension-settings.
- machine_only() in relay.py: POST /relay/calls, GET /relay/calls/{job_id}, GET /relay/presence. An interactive token gets 403.
- machine_or_user(name) in core/kata_core/api/deps.py: a machine token passes only when name is in [oidc] machine_routes; an interactive token passes everywhere.
  - jobs.pull: GET /jobs/next.
  - jobs.result: POST /jobs/{job_id}/result.
  - jobs.output: POST /jobs/{job_id}/output, GET and POST /jobs/{job_id}/usage, POST /jobs/{job_id}/usage/addon, GET /jobs/{job_id}/document/file.
  - jobs.fail: POST /jobs/{job_id}/fail.
  - events.ingest: POST /v1/events.
  - exam.analysis.next: GET /exam-mode/analysis/next.
  - exam.analysis.output: POST /exam-mode/analysis/{ticket}/output, GET and POST /exam-mode/analysis/{ticket}/usage.
  - exam.analysis.fail: POST /exam-mode/analysis/{ticket}/fail.
- Every other route uses current_user (the Caller alias of each module). The POST /relay/next, POST /relay/{job_id}/result and POST /relay/{job_id}/fail routes use current_user through AddonCaller, so an add-on machine token gets 403.
- config/kata.example.toml sets machine_routes to jobs.pull, jobs.result, jobs.output, jobs.fail, events.ingest, exam.analysis.next, exam.analysis.output and exam.analysis.fail. A deployed config can differ.

## Mismatches

- Table row with no operation: GET /capabilities. It is not a core route (the model host info service serves it), so this is by design.
- Operations with no table row (12): GET /quiz/mini, GET /quiz/sources, POST /quiz/sources, POST /quiz/sources/{source_id}/trust, POST /quiz/sources/{source_id}/revoke, POST /quiz/answer, POST /exams/import, POST /exams/{result_id}/confirm, POST /exams/{result_id}/dismiss, POST /concepts/merges/{merge_id}/undo, GET /v1/lists/{list_id}/items, POST /jobs/{job_id}/usage/addon. Auth as in the guards above; the quiz, exams and merge routes use current_user; GET /v1/lists/{list_id}/items was not read.
- Table claims with no matching code: the mcp scope on POST /mcp. No mcp scope check exists under core/kata_core, and the route uses current_user only. The 401 for an api token is not verified.
- Machine token claims: the table says a machine token passes on the jobs usage routes and the exam analysis routes. The code also needs the route name in [oidc] machine_routes, and the table does not say so.
- Wording only: the exam analysis usage 404 is "unknown ticket, or a ticket leased to another user" in the table; the response description is "ticket not leased".
