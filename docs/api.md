# API, provisioning and sign-in guide

This guide covers the core HTTP API, the skill list file format, the database and admin CLIs, and how to run the tests.

## Conventions

- Base address: the core listens on `core.host` and `core.port` (defaults `127.0.0.1` and `8080`).
- Bodies are JSON unless noted. Responses are JSON unless the status is 204 (no body).
- The schema of every route, the exam-mode `/exam-mode` routes included, is committed in [docs/openapi.json](openapi.json); the route table below is generated from it. Exam-mode request bodies have size caps: `site_host` at most 253 chars, `choices` at most 10 items of 300 chars each, `picked_topic_ids` at most 100 items; an oversized body is 422 before any row is written.
- Every route except `GET /v1/health/deep` and `GET /v1/oidc/extension-settings` needs `Authorization: Bearer <token>`, an OIDC access token from Pocket ID. A missing or malformed header returns 401 `missing bearer token`. An invalid token returns 401 `invalid or revoked token`.
- The user id always comes from the token, never from the body or the path.
- A route marked with a feature (`trainer`, `planning`) answers 404 with detail `feature disabled: <name>` when that feature is off in the config (`[<name>] enabled`).

## Routes

Every route has one row in the generated table below. Its Auth column names the token kind, its Feature column the feature guard; Params, Body, Success and Errors follow, with each error status and its condition.


The relay routes never share a token kind: the worker's machine token cannot call `/relay/next`, and the add-on's user token cannot enqueue or read a call as the worker. `lease_expires_at` is the value `/relay/next` returned, echoed back so an answer or failure only lands on the lease the add-on holds. A call that is not answered within `[relay] timeout_seconds` (210) gives up on the caller's side; the add-on posts its answer within its own budget of 195 s, so the local call and the cloud fallback fit inside the lease. The relay adds no route that returns a URL to the add-on. The full schema is in [docs/openapi.json](openapi.json).

Relay contract v2 (`?target=` with `format=2`):

- `NeutralRequest` names no model, provider or URL, and an extra key is refused. Its fields are in the schema.
- `NeutralResult` carries the engine (`local` or `cloud`), the text and an advisory usage record, or none. Usage is recorded for the call owner's day (UTC) at result time, in the same transaction as the stored result, so a refused post records nothing.
- A failed call names its reason with `POST /relay/{job_id}/fail`. The reasons a v2 call can end with are `no_engine`, `secret_blocked` and the seven shared provider reasons (`no_credit`, `key_rejected`, `model_not_found`, `too_large`, `offline`, `permission_missing`, plus `secret_blocked`), the `ProviderReason` list of [core/kata_core/jobs/failure.py](../core/kata_core/jobs/failure.py), mirrored by the add-on's `PROVIDER_REASONS`.
- The fail route takes a reason from a fixed list, plus two optional fields from fixed vocabularies: the secret rule name and the prompt part (`system` or `user`) where the finding sits. The rule names are `aws_access_key`, `github_token`, `private_key`, `password_assignment` and `high_entropy`. Neither field carries matched text, and an extra field is a 422. A stored rule and found-in value reach the owner's job `Details` beside the reason.
- The server holds no model key. Job outputs carry `engine` (`local` or `cloud`), never a provider or model name.

Notes:

- `GET /jobs/next` answers 204 when nothing is queued. The worker polls it; there is no push channel.
- `modelhost.up`, `modelhost.use`, `modelhost.measure` and `modelhost.status` are queued with `POST /jobs` and read back with `GET /jobs/{job_id}`. The worker posts its answer with `POST /jobs/{job_id}/output`; the hook checks it ([core/kata_core/modelhost/job_kinds.py](../core/kata_core/modelhost/job_kinds.py)) and `output` stays null until then ([core/kata_core/api/routes/jobs.py](../core/kata_core/api/routes/jobs.py)). Only the GPU-PC worker claims them.
- `known` in `GET /jobs/{job_id}` is computed from the caller's marks. The model only picks the topic.
- Page scan jobs (queued by the extension, answered by the worker, read back with `GET /jobs/{job_id}`):
  - `scan.classify`: for chunked pages the worker sends the heads only, not the page text, and the output adds `picks`: the ids of the chunks that teach, in the model's order, each id once. Unknown or non-integer picks are dropped; when none is left, every chunk id the request kept is the answer. Output fields are in the schema.
  - `scan.extract`: the page key and block hashes are optional; without them the per-block concept memory is skipped. The worker output carries `engine` (`local` or `cloud`) and no provider or model name. Concepts the owner must choose keep no concept id and list their candidates.
  - A `scan.extract` block list over `[relay] max_chunk_bytes` is split into several worker requests; the output is one result for the whole job.
  - The model reply to `scan.extract` is a line format that the worker parses into per-block concepts and graph rows: see [docs/scan-line-format.md](scan-line-format.md).
- A topic created with `private: false` (the default) is shared. A private topic and a private alias belong to the caller.
- Concept marks are a second layer under topics. `state` is `known`, `learning` or `new`; a concept is visible when its topic is visible and it is shared or owned by the caller. `GET /concepts/marks` lists only the caller's marks. Topic marks (`/marks`) are unchanged.
- A concept made through `POST /concepts` belongs to its creator. A repeated label under the same topic and owner hits the unique index and the route answers 409.
- `POST /lesson-check` gives the state of each concept for the caller. `state` is `known`, `learning` or `abstain` from retrieval; a caller's mark gives its own state, which may be `new`. Retrieval never gives `new`: it cannot prove absence. `source` is `mark` when the caller's concept mark decides; then `evidence` is the mark's text. Otherwise `source` is `retrieval` and `evidence` is a list of retrieval hits, each with a source reference and a score. An abstain has source `none` and no evidence. The user id comes from the token, never from the body.
- `POST /v1/courses` queues the worker job `course.generate`. Its output hook stores the drafts and queues `course.publish`, which sends the course source to the learn platform and polls its build. The course `publish_state` (`draft`, `queued`, `building`, `ready` or `failed`) follows that job; `open_url` is set only when it is `ready`. Core builds no course itself. `DELETE /v1/courses/{course_id}` returns 204 after the local delete and queues a core-run `course.unpublish` job that deletes the course upstream by its stored learn id; the upstream call runs off the request, so its failure never changes the 204.
- A course title is unique per user after normalisation (lower case, trimmed, runs of whitespace as one space). The count and the insert run under a row lock on the user, so two creates cannot both pass the limit. Course errors carry a code and a message in `detail`; the 404 stays plain text.
- ETag and If-Match: `GET /v1/courses/{course_id}/progress` returns the revision as an `ETag`. `PUT` and `PATCH` on the same path need an `If-Match` header carrying the revision: a missing header is 428, a value that is not a revision number is 400. A revision mismatch answers 412, and the body holds the current document. `PATCH` answers 412 also when no document is stored yet: PUT first.
- Content-Type and Content-Length: `POST /reader/documents` takes the raw file, so its `Content-Type` must be `application/pdf`, `image/png`, `image/jpeg` or `image/webp`; another type is 415, and magic bytes that do not match the type are 400. A refusal stores nothing. `POST /exam-mode/import` applies its size cap by `Content-Length` or as the body streams.
- Machine tokens: a machine token passes a route whose Auth column is `user-or-machine:<route name>` only when that route name is listed in `[oidc] machine_routes`. An interactive token passes every such route. A deployed config can list other names than the example config.
- Capabilities: `GET /capabilities` is not a core route. The model host info service serves it at `[modelhost] info_url` (default `http://127.0.0.1:11435`); the worker reads it, see [worker](modules/worker.md).

## Route reference (generated)

<!-- BEGIN GENERATED: routes -->
| Method | Path | Auth | Feature | Params | Body | Success | Errors |
| --- | --- | --- | --- | --- | --- | --- | --- |
| GET | /auth/me | user |  | authorization | none | 200 MeResponse | 401 user no longer exists; 422 Validation Error |
| POST | /concepts | user |  | authorization | ConceptIn | 200 ConceptOut | 404 topic not visible to the caller; 409 label already taken in this topic; 422 Validation Error |
| POST | /concepts/block-state | user |  | authorization | BlockStateIn | 200 BlockStateOut | 404 a concept not visible to the caller; 422 empty concept list |
| GET | /concepts/ignored | user |  | authorization | none | 200 list of IgnoredConceptOut | 422 Validation Error |
| GET | /concepts/marks | user |  | authorization | none | 200 list of ConceptMarkOut | 422 Validation Error |
| POST | /concepts/merges/{merge_id}/undo | user |  | merge_id, authorization | none | 204 none | 404 merge not found or not the caller's; 422 Validation Error |
| GET | /concepts/sorted | user |  | sort, order, authorization | none | 200 list of ConceptListOut | 422 unknown sort field or order |
| DELETE | /concepts/{concept_id} | user |  | concept_id, authorization | none | 204 none | 403 concept is shared, so it cannot be deleted; 404 concept not visible to the caller; 422 Validation Error |
| GET | /concepts/{concept_id}/aliases | user |  | concept_id, authorization | none | 200 list of ConceptAliasOut | 404 concept not visible to the caller; 422 Validation Error |
| POST | /concepts/{concept_id}/aliases | user |  | concept_id, authorization | ConceptAliasIn | 200 ConceptAliasOut | 404 concept not visible to the caller; 409 alias already exists; 422 Validation Error |
| DELETE | /concepts/{concept_id}/ignore | user |  | concept_id, authorization | none | 204 none | 404 caller does not ignore the concept; 422 Validation Error |
| PUT | /concepts/{concept_id}/ignore | user |  | concept_id, authorization | none | 204 none | 404 concept not visible to the caller; 422 Validation Error |
| DELETE | /concepts/{concept_id}/mark | user |  | concept_id, authorization | none | 204 none | 404 caller has no mark on the concept; 422 Validation Error |
| PUT | /concepts/{concept_id}/mark | user |  | concept_id, authorization | ConceptMarkIn | 200 ConceptMarkOut | 404 concept not visible to the caller; 422 unknown mark state |
| POST | /concepts/{concept_id}/viewed | user |  | concept_id, authorization | none | 204 none | 404 concept not visible to the caller; 422 Validation Error |
| GET | /exam-mode/analysis/next | user-or-machine:exam.analysis.next |  | import_items, authorization | none | 200 NextOut; 204 none | 422 Validation Error |
| POST | /exam-mode/analysis/{ticket}/fail | user-or-machine:exam.analysis.fail |  | ticket, authorization | none | 204 none | 404 unknown ticket, or a ticket leased to another user; 422 Validation Error |
| POST | /exam-mode/analysis/{ticket}/output | user-or-machine:exam.analysis.output |  | ticket, authorization | none | 204 none | 404 unknown ticket, or a ticket leased to another user; 422 bad reply body; the signal is marked failed and the item is dropped |
| POST | /exam-mode/analysis/{ticket}/renew | user-or-machine:exam.analysis.fail |  | ticket, authorization | none | 204 none | 404 unknown ticket, a ticket leased to another user, or an expired lease; 422 Validation Error |
| GET | /exam-mode/analysis/{ticket}/usage | user-or-machine:exam.analysis.output |  | ticket, authorization | none | 200 UsageOut | 404 unknown ticket, or a ticket leased to another user; 422 Validation Error |
| POST | /exam-mode/analysis/{ticket}/usage | user-or-machine:exam.analysis.output |  | ticket, authorization | JobUsageIn | 204 none | 404 unknown ticket, or a ticket leased to another user; 422 negative or non-integer micro_usd |
| POST | /exam-mode/import | user |  | authorization | none | 202 ImportPendingOut | 413 file over max_import_chars bytes, by Content-Length or as streamed; 422 body is not UTF-8 text; 503 preview store or analysis lane full |
| GET | /exam-mode/import/{ticket} | user |  | ticket, authorization | none | 200 ImportReadyOut; 202 ImportPendingOut | 404 another user's ticket, or an unknown one; 410 preview past preview_ttl_seconds; 422 Validation Error |
| POST | /exam-mode/import/{ticket}/confirm | user |  | ticket, authorization | kata_core__api__routes__exam_mode_import__ConfirmIn | 200 ImportConfirmedOut | 404 another user's ticket, or an unknown one; 409 preview pending, or an exam session is open; 410 preview expired; 422 kept positions empty, repeated or outside the preview |
| GET | /exam-mode/rules | user |  | authorization | none | 200 RulesOut | 422 Validation Error; 503 rules file cannot be read or fails its checks |
| POST | /exam-mode/sessions | user |  | authorization | none | 200 SessionOut | 422 Validation Error |
| GET | /exam-mode/sessions/{session_id} | user |  | session_id, authorization | none | 200 SessionOut | 404 another user's session id, or an unknown id; 422 Validation Error |
| POST | /exam-mode/sessions/{session_id}/end | user |  | session_id, authorization | none | 200 SessionOut | 404 another user's session id, or an unknown id; 422 Validation Error |
| POST | /exam-mode/sessions/{session_id}/pages | user |  | session_id, authorization | kata_core__api__routes__exam_mode__PageIn | 202 PageAcceptedOut | 404 another user's session id, or an unknown id; 409 session ended; 413 page over max_page_chars; 422 Validation Error; 503 analysis lane full |
| GET | /exam-mode/sessions/{session_id}/proposals | user |  | session_id, authorization | none | 200 list of ProposalOut | 404 another user's session id, or an unknown id; 409 session still open; a lazily idle session ends first; 422 Validation Error |
| POST | /exam-mode/sessions/{session_id}/proposals/confirm | user |  | session_id, authorization | kata_core__api__routes__exam_mode_proposals__ConfirmIn | 200 DecisionOut | 404 another user's session id, or an unknown id; 409 session still open; 422 no such proposal key, a concept or topic not visible to the user, or a name proposal without topic_id |
| POST | /exam-mode/sessions/{session_id}/proposals/dismiss | user |  | session_id, authorization | DismissIn | 200 DecisionOut | 404 another user's session id, or an unknown id; 409 session still open; 422 no such proposal key in the session |
| GET | /exam-mode/sessions/{session_id}/proposals/why | user |  | session_id, authorization | none | 200 WhyOut | 404 another user's session id, or an unknown id; 409 session still open; a lazily idle session ends first; 422 Validation Error |
| POST | /exam-mode/sessions/{session_id}/result | user |  | session_id, authorization | ResultIn | 200 SessionOut | 404 another user's session id, or an unknown id; 422 score over the cap |
| POST | /exam-mode/sessions/{session_id}/signals | user |  | session_id, authorization | SignalIn | 200 SignalRepeatOut; 202 SignalAcceptedOut | 404 another user's session id, or an unknown id; 409 session ended; 422 question over max_question_chars; 503 analysis lane full; the row is marked failed |
| POST | /exams/import | user |  | authorization | none | 200 ExamOut | 413 the body is over [exams] max_import_bytes; 422 the payload is malformed, not UTF-8, or names a concept the caller cannot see |
| POST | /exams/{result_id}/confirm | user |  | result_id, authorization | kata_core__api__routes__exams__ConfirmIn | 200 ExamOut | 404 the result or a concept is not the caller's or not visible; 409 the result is not pending; 422 Validation Error |
| POST | /exams/{result_id}/dismiss | user |  | result_id, authorization | none | 200 ExamOut | 404 the result is not the caller's; 409 the result is not pending; 422 Validation Error |
| POST | /import | user |  | authorization | none | 200 ImportResponse | 413 body over [importing] max_bytes; 422 bad line or body not UTF-8; nothing changes |
| POST | /jobs | user |  | authorization | EnqueueRequest | 200 EnqueueResponse | 422 a modelhost kind whose payload its allow-list refuses |
| GET | /jobs/next | user-or-machine:jobs.pull |  | kind, authorization | none | 200 ClaimResponse; 204 none | 422 Validation Error |
| GET | /jobs/{job_id} | user |  | job_id, authorization | none | 200 JobStatusResponse | 404 job not found; 422 Validation Error |
| POST | /jobs/{job_id}/cancel | user |  | job_id, authorization | none | 204 none | 404 job not found or not the caller's; 422 Validation Error |
| GET | /jobs/{job_id}/document/file | user-or-machine:jobs.output |  | job_id, lease_expires_at, authorization | none | 200 none | 404 job not found, not leased, lease mismatch, not the caller's, or the job has no document or it is gone; 422 Validation Error |
| POST | /jobs/{job_id}/fail | user-or-machine:jobs.fail |  | job_id, lease_expires_at, authorization | none | 204 none | 404 job not found or not leased by the caller; 422 an unknown error code, more than 8 detail entries, a bad provider or an outcome outside FailureOutcome |
| POST | /jobs/{job_id}/lease | user-or-machine:jobs.result |  | job_id, lease_expires_at, authorization | none | 200 RenewResponse | 404 job not found, not leased by the caller, or its lease expired; 422 Validation Error |
| POST | /jobs/{job_id}/output | user-or-machine:jobs.output |  | job_id, lease_expires_at, authorization | OutputRequest | 204 none | 404 job not found or not leased by the caller; 413 output above [jobs] max_output_bytes; 422 the job kind has no output hook (nothing stored) |
| POST | /jobs/{job_id}/result | user-or-machine:jobs.result |  | job_id, lease_expires_at, authorization | ResultRequest | 204 none | 404 job not found or not leased by the caller; 422 Validation Error |
| GET | /jobs/{job_id}/usage | user-or-machine:jobs.output |  | job_id, lease_expires_at, authorization | none | 200 UsageOut | 404 job not found, not leased, lease mismatch, or an interactive caller who does not own it; 422 Validation Error |
| POST | /jobs/{job_id}/usage | user-or-machine:jobs.output |  | job_id, lease_expires_at, authorization | JobUsageIn | 204 none | 404 job not found, not leased, lease mismatch, or an interactive caller who does not own it; 422 negative or non-integer micro_usd |
| POST | /jobs/{job_id}/usage/addon | user-or-machine:jobs.output |  | job_id, lease_expires_at, authorization | AddonUsageIn | 204 none | 422 Validation Error |
| GET | /jokes/next | user |  | authorization | none | 200 JokeOut | 404 `jokes disabled` when `[jokes] enabled` is false, or `no joke cached` when the cache is empty; 422 Validation Error |
| GET | /jokes/sources | user |  | authorization | none | 200 list of kata_core__api__routes__jokes__SourceOut | 422 Validation Error |
| POST | /lesson-check | user |  | authorization | LessonCheckIn | 200 LessonCheckOut | 404 a concept is not visible to the caller (nothing partial is returned); 422 empty or non-integer list of concept ids |
| GET | /marks | user |  | authorization | none | 200 list of MarkOut | 422 Validation Error |
| DELETE | /marks/{topic_id} | user |  | topic_id, authorization | none | 204 none | 404 caller has no mark on the topic; 422 Validation Error |
| PUT | /marks/{topic_id} | user |  | topic_id, authorization | MarkIn | 200 MarkOut | 404 topic not visible to the caller; 422 Validation Error |
| POST | /mcp | user |  | authorization | none | 200 none | 401 the bearer token is missing or invalid; 403 a machine token is refused; 422 Validation Error |
| POST | /quiz/answer | user |  | authorization | kata_core__api__routes__quiz__AnswerIn | 200 kata_core__api__routes__quiz__AnswerOut | 404 the question, or the concept, is not visible to the caller; 422 the choice is not one of the question's choices |
| GET | /quiz/mini | user |  | limit, page_url, track_id, authorization | none | 200 list of QuestionOut | 404 the track is missing or is not the caller's; 422 page_url and track_id were both given |
| GET | /quiz/sources | user |  | authorization | none | 200 list of AllowedSourceOut | 422 Validation Error |
| POST | /quiz/sources | user |  | authorization | kata_core__api__routes__quiz__SourceIn | 202 EnqueueResponse | 400 the URL has no host, or the host is pending: the owner must trust it first (nothing is fetched); 422 Validation Error |
| POST | /quiz/sources/{source_id}/revoke | user |  | source_id, authorization | none | 204 none | 404 the row is not the caller's; 422 Validation Error |
| POST | /quiz/sources/{source_id}/trust | user |  | source_id, authorization | none | 204 none | 404 the row is not the caller's; 422 Validation Error |
| POST | /reader/documents | user |  | authorization | none | 202 DocumentAccepted | 400 magic bytes do not match the type; 409 reader_disabled: [reader] enabled is off; 413 body over [reader] max_file_bytes; 415 content type not accepted; 422 Validation Error |
| GET | /reader/documents/{document_id} | user |  | document_id, authorization | none | 200 DocumentOut | 404 document not found or not the caller's; 422 Validation Error |
| GET | /reader/documents/{document_id}/file | user |  | document_id, authorization | none | 200 none | 404 document not found, not the caller's, or its content is already gone; 422 Validation Error |
| POST | /relay/calls | machine |  | authorization | CallRequest | 200 CallResponse | 413 request over [relay] max_request_bytes; 422 Validation Error |
| GET | /relay/calls/{job_id} | machine |  | job_id, user_id, authorization | none | 200 CallStatusResponse | 404 call not found for that user; 422 Validation Error |
| GET | /relay/next | user |  | kind, target, format, authorization | none | 200 NextResponse; 204 none | 400 format=2 missing, with a message to update the add-on; 422 target missing, or target with kind |
| GET | /relay/presence | machine |  | user_id, kind, authorization | none | 200 PresenceResponse | 422 Validation Error |
| POST | /relay/{job_id}/fail | user |  | job_id, lease_expires_at, authorization | FailRequest | 204 none | 409 call not leased to the caller under that lease; 422 reason outside that list |
| POST | /relay/{job_id}/result | user |  | job_id, lease_expires_at, authorization | AnswerRequest | 204 none | 400 a body with the removed answer string, with a message to update the add-on; 409 call not leased to the caller under that lease, or already answered; 413 answer over [relay] max_answer_bytes; 422 no result key |
| POST | /scan/choice | user |  | authorization | ChoiceIn | 204 none | 404 topic or concept not visible to the caller; 422 concept belongs to another topic |
| GET | /scan/classification | user |  | page_key, authorization | none | 200 ClassificationOut | 404 no cached classification for the page, or its topic not visible; 422 Validation Error |
| GET | /scan/marks | user |  | page_key, authorization | none | 200 PageMarksOut | 404 no cached classification for the page, or its topic not visible; 422 Validation Error |
| GET | /scan/overview | user |  | topic_id, authorization | none | 200 ScanOverviewOut | 404 topic not visible to the caller; 422 Validation Error |
| POST | /scan/reassign | user |  | authorization | ReassignIn | 204 none | 404 topic or a concept not visible to the caller; 422 concept is not in the topic |
| POST | /study/calibration | user |  | authorization | kata_core__api__routes__study_calibration__StartIn | 201 CalibrationOut | 404 no concept with this id; 422 Validation Error |
| POST | /study/calibration/{run_id}/answer | user |  | run_id, authorization | kata_core__api__routes__study_calibration__AnswerIn | 200 CalibrationOut | 404 no calibration run with this id for the caller; 409 the run has ended, or the question cap, the minute cap or a closed bracket refuses the answer; 422 Validation Error |
| POST | /study/calibration/{run_id}/next | user |  | run_id, authorization | none | 200 CalibrationOut | 404 no calibration run with this id for the caller; 422 Validation Error |
| POST | /study/explain-back | user |  | authorization | ExplainIn | 202 ExplainQueuedOut | 404 concept is not visible to the caller; 422 concept has no visible points to explain back |
| GET | /study/explain-back/{job_id} | user |  | job_id, authorization | none | 200 ExplainResultOut | 404 no explain back ask with this id for the caller; 422 Validation Error |
| GET | /summary | user |  | url, text_sha256, authorization | none | 200 SummaryOut | 404 no summary cached for (url, text_sha256); 422 Validation Error |
| POST | /summary | user |  | authorization | kata_core__api__routes__summary__PageIn | 200 SummaryDoneOut; 202 EnqueueResponse | 413 text over [summary] max_text_chars; 422 text holds a prompt marker |
| GET | /topics | user |  | authorization | none | 200 list of kata_core__api__routes__topics__TopicOut | 422 Validation Error |
| POST | /topics | user |  | authorization | TopicIn | 200 kata_core__api__routes__topics__TopicOut | 422 empty fields |
| POST | /topics/{topic_id}/aliases | user |  | topic_id, authorization | AliasIn | 200 AliasOut | 404 topic not found; 422 Validation Error |
| GET | /usage | user |  | authorization | none | 200 UsageReadOut | 422 Validation Error |
| POST | /usage | user |  | authorization | UsageIn | 204 none | 422 negative or non-integer `micro_usd` |
| GET | /usage/month | user |  | authorization | none | 200 UsageMonthOut | 422 Validation Error |
| GET | /v1/courses | user | trainer | limit, before_id, authorization | none | 200 CoursePageOut | 422 `limit` outside 1..100 |
| POST | /v1/courses | user | trainer | authorization | CourseIn | 202 CourseAcceptedOut | 409 `course_limit` at the limit, or `course_name_taken` for a title the user already has; 422 `course_title_empty`, the gap rule finds nothing to study, or a named concept is not visible to the caller |
| DELETE | /v1/courses/{course_id} | user | trainer | course_id, authorization | none | 204 none | 404 course not found or not the caller's; 422 Validation Error |
| GET | /v1/courses/{course_id} | user | trainer | course_id, authorization | none | 200 CourseOut | 404 course not found or not the caller's; 422 Validation Error |
| POST | /v1/courses/{course_id}/lessons/{lesson_id}/check | user | trainer | course_id, lesson_id, authorization | CheckIn | 200 CheckAnswerOut | 404 the path or the lesson is missing, foreign or a drill; 409 `lesson_not_ready`: the lesson has no content yet; `already_answered`: the question was answered with another choice; 422 `question_out_of_range`: the question or the choice is not the lesson's |
| POST | /v1/courses/{course_id}/lessons/{lesson_id}/open | user | trainer | course_id, lesson_id, authorization | none | 202 PathOut | 404 the path or the lesson is missing, foreign or a drill; 409 `outline_not_started`: the outline is not accepted; `no_sources`: the goal has no source; `goal_gone`: the goal was deleted; 422 `payload_too_large`: the lesson payload is over the relay cap |
| GET | /v1/courses/{course_id}/path | user | trainer | course_id, authorization | none | 200 PathOut | 404 the path is missing, foreign or a drill; 422 Validation Error |
| PUT | /v1/courses/{course_id}/path/outline | user | trainer | course_id, authorization | OutlineIn | 200 PathOut | 404 the path is missing, foreign or a drill; 409 `lesson_started`: a started lesson is removed or changes concepts; `goal_gone`: the goal was deleted; 422 an empty list or title, a title over 120 characters, a concept that is not one of the goal or stands twice, a lesson with no concept (`empty_concepts`), a lesson id sent twice (`lesson_id_repeated`), or a lesson id not of the path |
| POST | /v1/courses/{course_id}/path/start | user | trainer | course_id, authorization | none | 200 PathOut | 404 the path is missing, foreign or a drill; 422 Validation Error |
| GET | /v1/courses/{course_id}/progress | user | trainer | course_id, authorization | none | 200 ProgressGetOut | 404 course not found or not the caller's; 422 Validation Error |
| PATCH | /v1/courses/{course_id}/progress | user | trainer | course_id, if-match, authorization | none | 200 none | 400 `If-Match` not a revision number, or body malformed; 404 course not found or not the caller's; 409 course not ready; 412 revision mismatch, or no document stored yet (revision 0, `doc` null): PUT first; 413 body above `[trainer] max_progress_bytes`; 422 Validation Error; 428 no `If-Match` header |
| PUT | /v1/courses/{course_id}/progress | user | trainer | course_id, import, if-match, authorization | none | 200 ProgressPutOut | 400 `If-Match` not a revision number, or body malformed; 404 course not found or not the caller's; 409 course not ready; 412 revision mismatch; the body's `revision` and `doc` hold the current document; 413 body above `[trainer] max_progress_bytes`; 422 Validation Error; 428 no `If-Match` header |
| POST | /v1/courses/{course_id}/regenerate | user | trainer | course_id, authorization | none | 202 CourseAcceptedOut | 404 course not found or not the caller's; 409 `course_busy` while the course is queued, generating or building; `course_is_path` for a path; 422 `nothing_to_study` when no concept is left |
| GET | /v1/courses/{course_id}/regenerate-preview | user | trainer | course_id, authorization | none | 200 RegeneratePreviewOut | 404 course not found or not the caller's; 409 `course_is_path` for a path, which is changed by its outline; 422 Validation Error |
| POST | /v1/decision-points/{point_id}/decide | user | planning | point_id, authorization | DecideIn | 200 PointOut | 404 the point is missing, not the caller's, decided, or the switch is bad; 422 unknown choice |
| POST | /v1/events | user-or-machine:events.ingest |  | authorization | EventsIn | 200 EventsOut | 404 machine token names a `user_sub` that no user has; 422 more than 100 events, body not in that shape, `user_sub` sent by an interactive token, or `user_sub` missing from a machine token |
| GET | /v1/graph/concepts/{concept_id} | user |  | concept_id, authorization | none | 200 GraphConceptOut | 404 concept not found; 422 Validation Error |
| GET | /v1/graph/concepts/{concept_id}/merges | user |  | concept_id, authorization | none | 200 list of ConceptMergeOut | 404 concept not found; 422 Validation Error |
| GET | /v1/graph/match/questions | user |  | authorization | none | 200 list of MatchQuestionOut | 422 Validation Error |
| POST | /v1/graph/match/questions/{question_id}/accept | user |  | question_id, authorization | none | 200 QuestionDecisionOut | 404 question not found; 409 already rejected; 422 Validation Error |
| POST | /v1/graph/match/questions/{question_id}/reject | user |  | question_id, authorization | none | 200 QuestionDecisionOut | 404 question not found; 409 already accepted; 422 Validation Error |
| GET | /v1/graph/merges/{merge_id} | user |  | merge_id, authorization | none | 200 ConceptMergeOut | 404 merge not found; 422 Validation Error |
| POST | /v1/graph/merges/{merge_id}/undo | user |  | merge_id, authorization | none | 200 ConceptMergeOut | 404 merge not found; 422 Validation Error |
| GET | /v1/graph/pages | user |  | page_key, authorization | none | 200 GraphPageOut | 422 Validation Error |
| GET | /v1/graph/topics | user |  | authorization | none | 200 list of GraphTopicOut | 422 Validation Error |
| GET | /v1/health/deep | none |  | none | none | 200 DeepHealthOkOut | 503 the database is unreachable or migrations are pending |
| GET | /v1/journal | user |  | limit, before_id, authorization | none | 200 JournalPageOut | 422 `limit` outside 1..200 |
| GET | /v1/learn/courses/{course}/topic-stats | user |  | course, authorization | none | 200 object | 404 learn integration off (`[learn_api] base_url` empty), user has no learn identity, or learn course not found; 422 Validation Error; 502 other learn failure or a bad payload shape; 504 learn platform did not answer |
| GET | /v1/learning-record/concepts/{concept_id} | user |  | concept_id, limit, authorization | none | 200 ConceptRecordOut | 404 concept not found; 422 Validation Error |
| GET | /v1/learning-record/questions | user |  | authorization | none | 200 list of OpenQuestionOut | 422 Validation Error |
| POST | /v1/learning-record/questions/{question_id}/answer | user |  | question_id, authorization | kata_core__api__routes__learning_record__AnswerIn | 200 kata_core__api__routes__learning_record__AnswerOut | 404 question not found; 409 question already answered; 422 Validation Error |
| GET | /v1/lists | user |  | authorization | none | 200 list of ListOut | 422 Validation Error |
| POST | /v1/lists | user |  | authorization | ListNameIn | 200 ListOut | 409 the caller already has a list with this name; 422 blank list name |
| GET | /v1/lists/concept/{concept_id} | user |  | concept_id, authorization | none | 200 list of ListOut | 404 concept not visible to the caller; 422 Validation Error |
| DELETE | /v1/lists/{list_id} | user |  | list_id, authorization | none | 204 none | 404 list not found or not the caller's; 422 Validation Error |
| PATCH | /v1/lists/{list_id} | user |  | list_id, authorization | ListNameIn | 200 ListOut | 404 list not found or not the caller's; 409 the caller already has a list with the new name; 422 blank list name |
| POST | /v1/lists/{list_id}/concepts | user |  | list_id, authorization | ConceptIdsIn | 200 AddedOut | 404 list not found or not the caller's; 422 a concept is unknown or not visible (nothing added) |
| DELETE | /v1/lists/{list_id}/concepts/{concept_id} | user |  | list_id, concept_id, authorization | none | 204 none | 404 list not the caller's, or concept not in the list; 422 Validation Error |
| POST | /v1/lists/{list_id}/course | user | trainer | list_id, authorization | CourseFromListIn | 202 CourseAcceptedOut | 404 list not found or not the caller's; 422 list has no concepts, a concept is not visible, or the title is empty |
| GET | /v1/lists/{list_id}/items | user |  | list_id, authorization | none | 200 ListItemsOut | 404 list not found or not the caller's; 422 Validation Error |
| POST | /v1/lists/{list_id}/topics/{topic_id} | user |  | list_id, topic_id, authorization | none | 200 AddedOut | 404 list or topic not found or not the caller's; 422 Validation Error |
| GET | /v1/messages | user |  | authorization | none | 200 MessagesOut | 422 Validation Error |
| GET | /v1/oidc/extension-settings | none |  | none | none | 200 ExtensionSettingsOut | 503 extension sign-in is not configured when [oidc] issuer or extension_client_id is empty |
| GET | /v1/review/concepts | user |  | q, state, ids, sort, order, authorization | none | 200 list of ReviewConceptOut | 422 a bad sort or order, or an ids item that is not an integer |
| GET | /v1/review/tree | user |  | q, state, ids, authorization | none | 200 list of AreaOut | 422 ids is not a comma list of integers |
| GET | /v1/study/asks/{job_id} | user |  | job_id, authorization | none | 200 AskOut | 404 no study ask with this id for the caller; 422 Validation Error |
| GET | /v1/study/asks/{job_id}/grade | user |  | job_id, authorization | none | 200 GradeOut | 404 no grade ask with this id for the caller; 422 Validation Error |
| POST | /v1/study/assistant/conversations | user |  | authorization | kata_core__api__routes__study_assistant__StartIn | 201 ConversationOut | 422 Validation Error |
| GET | /v1/study/assistant/conversations/{conversation_id} | user |  | conversation_id, authorization | none | 200 ConversationOut | 404 no conversation with this id for the caller; 422 Validation Error |
| POST | /v1/study/assistant/conversations/{conversation_id}/turns | user |  | conversation_id, authorization | TurnIn | 200 ConversationOut | 404 no conversation, button target or check turn with this id for the caller; 409 the check turn already has an answer that is pending or graded; 422 a button turn without the concept it needs, or a check answer with a button or blank text |
| GET | /v1/study/attempts | user |  | limit, authorization | none | 200 list of AttemptOut | 422 Validation Error |
| POST | /v1/study/attempts | user |  | authorization | AttemptIn | 201 AttemptCreated | 422 the attempt names no point or concept, or a point or concept is unknown |
| GET | /v1/study/daily | user |  | authorization | none | 200 DailyOut | 422 Validation Error |
| POST | /v1/study/daily/items/{point_id}/answer | user |  | point_id, authorization | kata_core__api__routes__study_daily__AnswerIn | 200 kata_core__api__routes__study_daily__AnswerOut | 404 no item of today's day with this point id for the caller; 409 the item is already answered today; 422 Validation Error; 503 the study_quick model chain is not configured |
| GET | /v1/study/goals | user |  | include_archived, authorization | none | 200 list of kata_core__api__routes__study_goals__GoalOut | 422 Validation Error |
| POST | /v1/study/goals | user |  | authorization | kata_core__api__routes__study_goals__GoalIn | 201 kata_core__api__routes__study_goals__GoalOut | 404 no track with this id for the caller; 422 Validation Error |
| POST | /v1/study/goals/{goal_id}/archive | user |  | goal_id, authorization | none | 200 kata_core__api__routes__study_goals__GoalOut | 404 no goal with this id for the caller; 422 Validation Error |
| POST | /v1/study/goals/{goal_id}/import | user |  | goal_id, authorization | none | 200 ImportOut | 404 no goal with this id for the caller; 422 the goal has no track to import from |
| GET | /v1/study/known | user |  | authorization | none | 200 list of KnownOut | 422 Validation Error |
| GET | /v1/study/profile | user |  | authorization | none | 200 ProfileOut | 422 Validation Error |
| PUT | /v1/study/profile | user |  | authorization | ProfileIn | 200 ProfileOut | 422 Validation Error |
| POST | /v1/study/quizzes | user |  | authorization | none | 201 QuizOut | 422 Validation Error |
| GET | /v1/study/quizzes/{quiz_id} | user |  | quiz_id, authorization | none | 200 QuizOut | 404 no quiz with this id for the caller; 422 Validation Error |
| POST | /v1/study/quizzes/{quiz_id}/items/{pos}/answer | user |  | quiz_id, pos, authorization | kata_core__api__routes__study_quiz__AnswerIn | 200 kata_core__api__routes__study_quiz__AnswerOut | 404 no quiz item with this id for the caller; 409 the item is already answered or awaiting its model grade; 422 Validation Error; 503 the study_quick model chain is not configured |
| GET | /v1/study/reports | user |  | authorization | none | 200 list of ReportOut | 422 Validation Error |
| POST | /v1/study/reports | user |  | authorization | ReportIn | 201 ReportOut | 404 the concept or point is not visible to the caller; 422 Validation Error |
| POST | /v1/study/reports/{report_id}/accept | user |  | report_id, authorization | none | 200 ReportOut | 404 no report of the caller has this id; 422 Validation Error |
| POST | /v1/study/reports/{report_id}/reject | user |  | report_id, authorization | none | 200 ReportOut | 404 no report of the caller has this id; 422 Validation Error |
| POST | /v1/study/transcripts | user |  | authorization | TranscriptIn | 202 TranscriptQueuedOut | 413 transcript is longer than [study].transcript_max_chars; 422 Validation Error |
| POST | /v1/study/transcripts/offers/{offer_id}/accept | user |  | offer_id, authorization | none | 200 OfferOut | 404 no open offer with this id for the caller; 422 Validation Error |
| POST | /v1/study/transcripts/offers/{offer_id}/dismiss | user |  | offer_id, authorization | none | 200 OfferOut | 404 no open offer with this id for the caller; 422 Validation Error |
| GET | /v1/study/transcripts/{job_id} | user |  | job_id, authorization | none | 200 OffersOut | 404 no transcript ask with this id for the caller; 422 Validation Error |
| GET | /v1/tracks | user | planning | limit, before_id, authorization | none | 200 TrackPageOut | 422 limit outside 1..100 |
| POST | /v1/tracks | user | planning | authorization | TrackIn | 201 TrackOut | 422 an item names a module the caller cannot see (nothing is stored) |
| GET | /v1/tracks/goals | user | planning | track_ids, authorization | none | 200 GoalsBatchOut | 422 more than 50 ids, or an id that is not a positive integer |
| DELETE | /v1/tracks/{track_id} | user | planning | track_id, authorization | none | 204 none | 404 the track is missing or not the caller's; 422 Validation Error |
| GET | /v1/tracks/{track_id} | user | planning | track_id, authorization | none | 200 TrackOut | 404 the track is missing or belongs to another user; 422 Validation Error |
| PATCH | /v1/tracks/{track_id} | user | planning | track_id, authorization | TrackPatch | 200 TrackOut | 404 the track is missing or not the caller's; 422 an item names a module the caller cannot see (nothing is stored) |
| POST | /v1/tracks/{track_id}/decision-points | user | planning | track_id, authorization | PointIn | 201 PointOut | 404 the track is missing or belongs to another user; 422 invalid body |
| GET | /v1/tracks/{track_id}/goals | user | planning | track_id, authorization | none | 200 list of kata_core__api__routes__track_goals__GoalOut | 404 the track is missing or not the caller's; 422 Validation Error |
| POST | /v1/tracks/{track_id}/goals | user | planning | track_id, authorization | kata_core__api__routes__track_goals__GoalIn | 201 kata_core__api__routes__track_goals__GoalOut | 404 the track is missing or belongs to another user; 422 Validation Error |
| DELETE | /v1/tracks/{track_id}/goals/{goal_id} | user | planning | track_id, goal_id, authorization | none | 204 none | 404 the goal is missing or not on the track; 422 Validation Error |
| PATCH | /v1/tracks/{track_id}/goals/{goal_id} | user | planning | track_id, goal_id, authorization | GoalDeadlineIn | 200 kata_core__api__routes__track_goals__GoalOut | 404 the goal is missing or not on the track; 422 Validation Error |
| DELETE | /v1/tracks/{track_id}/goals/{goal_id}/concepts/{concept_id} | user | planning | track_id, goal_id, concept_id, authorization | none | 204 none | 404 the goal is missing or not on the track; 422 Validation Error |
| POST | /v1/tracks/{track_id}/goals/{goal_id}/course | user | trainer | track_id, goal_id, authorization | none | 200 PathOut; 201 PathOut | 404 the goal is missing or not on the track; 409 `no_sources` (the goal has no source), or `course_limit` or `course_name_taken`; 422 `nothing_to_study`: every concept is known or the goal has none |
| POST | /v1/tracks/{track_id}/goals/{goal_id}/list | user | planning | track_id, goal_id, authorization | ListIn | 201 GoalListOut | 404 the goal is missing or not on the track; 409 the user already has a list with that name; 422 the list name is blank |
| GET | /v1/tracks/{track_id}/goals/{goal_id}/sources | user | planning | track_id, goal_id, authorization | none | 200 list of kata_core__api__routes__track_goals__SourceOut | 404 the goal is missing or not on the track; 422 Validation Error |
| POST | /v1/tracks/{track_id}/goals/{goal_id}/sources | user | planning | track_id, goal_id, authorization | kata_core__api__routes__track_goals__SourceIn | 201 kata_core__api__routes__track_goals__SourceOut | 404 the goal is missing or not on the track; 422 a concept id is unknown or private (nothing is stored) |
| POST | /v1/tracks/{track_id}/source-reads | user | planning | track_id, authorization | SourceReadIn | 202 SourceReadQueuedOut | 404 track not found or not the caller's; 413 body over 30000 characters; 422 body blank after strip |
<!-- END GENERATED: routes -->

## Changing the API

1. Edit the pydantic model, or the route decorator, of the route under `core/kata_core/api/routes`.
2. Regenerate: `.venv/bin/python -m kata_core.api.openapi_export` (no arguments). It writes `docs/openapi.json`, `extension/src/generated/coreApi.ts` and the route reference in this file.
3. Fix the compile errors in the add-on: run `tsc --noEmit` in `extension`. Each error is a call site that used the old shape.
4. Commit the three generated files with the change: `docs/openapi.json`, `extension/src/generated/coreApi.ts` and `docs/api.md`. `tests/core/test_openapi_export.py` fails while any of them is stale.

Version skew: an installed add-on can be older than the server. Fields are only added, never removed or renamed. An existing field keeps its name and stays, so an older add-on still reads the fields it knows.

## Events and messages

`POST /v1/events` ingests a batch of device events. `GET /v1/messages` returns the caller's pending messages on their own. The user and device ids come from the token, never from the body.

Batch: at most 100 raw events; a longer batch returns 422. Each raw event is an object with an event id (1 to 64 characters, unique per user), a type, an occurred-at time with a zone offset, and a payload object.

Known types are `terminal.command`, `terminal.error` and `editor.<name>` (a non-empty name after `editor.`).

Each event gets one result, in input order, with its status and, for `rejected`, a reason. `event_id` is null when the raw event has no string `event_id`.

- `accepted`: the event is stored and goes to the policy.
- `duplicate`: the (user, `event_id`) pair is already stored. The payload is ignored; nothing is inserted.
- `rejected`: the event is refused. The checks run in this order, and the first failure is the reason:
  - `bad_envelope`: the raw event is not an object, a field is missing or has the wrong type, `event_id` length is outside 1..64, or `occurred_at` is not ISO 8601 with an offset.
  - `unknown_type`: `type` is not a known type.
  - `clock_skew`: `occurred_at` is more than `MAX_FUTURE_SKEW_SECONDS` 300 seconds after the server time. An event older than the server time is accepted here; the policy decides whether late events count.

Only accepted events reach the policy. Its decisions are queued as messages for the caller, each with an id, a kind, a body holding the decision time and its detail, and a creation time. Decision kinds are `quiet_mark`, `nudge` and `stop`.

Piggyback: the `messages` in the `POST /v1/events` response are the caller's pending messages, delivered in that same response after the batch is ingested.

Delivery is at-most-once. Each message is returned once: when it is returned, its `delivered_at` is set, and it is never sent again. `GET /v1/messages` and the piggyback both take up to 50 pending messages, oldest first. For each delivered message the server writes one journal entry of kind `message_delivered`, naming the message and its kind; `GET /v1/journal` shows these entries.

## MCP

`POST /mcp` answers one JSON-RPC 2.0 message per request body. It takes the same OIDC bearer tokens as the other routes. The user id comes from the token, never from the message. Batches are not supported: a JSON array gets `-32600`.

Methods:

- `initialize`: returns protocol version `2025-06-18`, capability `tools`, and server info `kata`.
- `notifications/initialized` and any valid notification (`jsonrpc: "2.0"`, string `method`, no `id`): no reply, HTTP 204. A malformed message without `id` still gets a `-32600` error reply (HTTP 200).
- `tools/list`: returns the two tools below with their input schemas.
- `tools/call`: runs one tool by `name` with `arguments`.

Tools:

- `kata_search` (`query` string, `limit` integer): visible entries for the query, one `[source_ref] body` line each, best first. `limit` is clamped to 1..10; default 5.
- `kata_concept_state` (`concept` string, 1 to 80 letters, digits, spaces, hyphens, underscores or dots): state and evidence of the caller's mark on that concept, or `no mark`.

Every tool result passes the MCP gate before it is returned ([core/kata_core/mcp/gate.py](../core/kata_core/mcp/gate.py)). An allowed result is quoted: a fixed data sentence, then each line prefixed `> `. A result over 4096 UTF-8 bytes, or with a secret finding, is blocked: the tool returns `isError: true` with no data, and the core writes one `egress_block` journal entry naming the tool and the rule.

Error codes (JSON-RPC `error.code`):

| Code | Meaning |
|---|---|
| -32700 | parse error: body is not valid JSON or UTF-8 |
| -32600 | invalid request: batch, non-object message, missing `jsonrpc: "2.0"` or string `method`, non-object `params` |
| -32601 | method not found |
| -32602 | invalid params: bad tool name, missing or wrongly typed argument, bad concept name |

Tool errors from the gate are not JSON-RPC errors: they come back as a normal result with `isError: true`.

## Skill list file format

The file is UTF-8 text, one skill per line:

```
Category / Topic
Category / Topic = Alias
# a comment line
```

- Blank lines and lines starting with `#` are ignored.
- Whitespace around names is trimmed.
- An optional `= Alias` suffix after the topic adds an alias.
- A malformed line returns 422 with the 1-based line number. An import with a malformed line changes nothing.

## Provisioning

### Configuration

The CLIs and the core read a TOML file. Its path comes from the `KATA_CONFIG` environment variable, or from `--config` where the CLI accepts it. Each key can be overridden by an environment variable named in the README. The example file is [config/kata.example.toml](../config/kata.example.toml) (it includes the `[exam_mode]` section and the `exam_analyse` task class). The `[learn_api]` scopes and audience default to empty; `open_url_template` defaults to `https://learn.invalid/courses/{learn_course_id}/`. `[oidc] audiences` (the accepted `aud` values of access tokens) is an empty list by default; a token `aud` must match one of `audiences` or the legacy `[oidc] audience` ([core/kata_core/auth/oidc.py](../core/kata_core/auth/oidc.py)).

The database password is not in the file. The file names an environment variable in `[database] password_env`; set that variable to the password.

### Core server

Run from the repository root with the core package on the path. The server listens on the `[core]` `host` and `port`:

```
PYTHONPATH=core python3 -m kata_core
```

### Database CLI

Run from the repository root with the core package on the path:

```
PYTHONPATH=core python3 scripts/db/kata_db.py create NAME
PYTHONPATH=core python3 scripts/db/kata_db.py migrate [--name NAME]
PYTHONPATH=core python3 scripts/db/kata_db.py drop NAME
```

- `create NAME` creates a database.
- `migrate` applies pending migrations to the configured database, or to `--name`.
- `drop NAME` drops a database if it exists.

### Admin CLI

Users exist only because an admin created them. There is no self sign-up.

```
PYTHONPATH=core python3 -m kata_core.auth.admin create-user NAME
```

- `create-user NAME` creates a user and prints its id.

## Sign-in flow

1. An admin runs `create-user` once for the person.
2. The person signs in with Pocket ID in the browser. The client sends the OIDC access token as `Authorization: Bearer <token>`.
3. Access ends when the identity provider stops issuing tokens for that person.

A machine token leases any user's exam item and can read its question text; `oidc.machine_routes` limits which routes a machine token may call.

## Tests

The tests need a reachable Postgres server. The database user named in the configuration must have the `CREATEDB` privilege, because the tests create and drop their own databases. Point the tests at the server with a config file set in `KATA_CONFIG`, and set the password environment variable it names. The tests fail, and do not skip, when Postgres is unreachable.

```
KATA_CONFIG=path/to/kata.toml python3 -m pytest tests
```
