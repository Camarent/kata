# API, provisioning and sign-in guide

This guide covers the core HTTP API, the skill list file format, the database and admin CLIs, and how to run the tests.

## Conventions

- Base address: the core listens on `core.host` and `core.port` (defaults `127.0.0.1` and `8080`).
- Bodies are JSON unless noted. Responses are JSON unless the status is 204 (no body).
- The schema of every route, the exam-mode `/exam-mode` routes included, is committed in [docs/openapi.json](openapi.json); the route list below is the human-readable view of it. Exam-mode request bodies have size caps: `site_host` at most 253 chars, `choices` at most 10 items of 300 chars each, `picked_topic_ids` at most 100 items; an oversized body is 422 before any row is written.
- Every route except `GET /v1/health/deep` and `GET /v1/oidc/extension-settings` needs `Authorization: Bearer <token>`, an OIDC access token from Pocket ID. A missing or malformed header returns 401 `missing bearer token`. An invalid token returns 401 `invalid or revoked token`.
- The user id always comes from the token, never from the body or the path.
- A route marked with a feature (`trainer`, `syllabus`, `planning`) answers 404 `{"detail": "feature disabled: <name>"}` when that feature is off in the config (`[<name>] enabled`).

## Routes

| Method | Path | Auth | Body | Success | Errors |
|---|---|---|---|---|---|
| GET | `/auth/me` | bearer | none | 200 `{"user_id": int, "name": str}` | 401 user no longer exists |
| GET | `/v1/oidc/extension-settings` | none | none | 200 `{"issuer": str, "client_id": str}` | 503 `extension sign-in is not configured` when `[oidc] issuer` or `extension_client_id` is empty |
| GET | `/topics` | bearer | none | 200 list of `{"id", "category", "label", "private"}` | |
| POST | `/topics` | bearer | `{"category": str, "label": str, "private": bool = false}` | 200 `{"id", "category", "label", "private"}` | 422 on empty fields |
| POST | `/topics/{topic_id}/aliases` | bearer | `{"alias": str}` | 200 `{"id", "topic_id", "alias", "private": true}` | 404 topic not found |
| POST | `/import` | bearer | raw UTF-8 text, skill list format (see below) | 200 `{"created_topics": int, "marked": int}` | 422 bad line or body not UTF-8; nothing changes |
| POST | `/jobs` | bearer | `{"payload": str}` | 200 `{"id": int}` | 422 a `modelhost.*` kind whose payload its allow-list refuses ([core/kata_core/api/routes/jobs.py](../core/kata_core/api/routes/jobs.py)); nothing queued |
| GET | `/jobs/next?kind=` | bearer | query: repeated `kind`, optional | 200 `{"id": int, "payload": str, "kind": str}` | 204 nothing queued; no `kind` means `tag` only |
| POST | `/jobs/{job_id}/result` | bearer | `{"category": str, "topic": str}` | 204 | 404 job not found or not leased by the caller |
| POST | `/jobs/{job_id}/fail` | bearer | `{"error": code or null, "detail": [{"provider", "outcome"}, ...] or null}`; `error` is a `FailureCode` and is stored as the job output `error` (null stores nothing); `detail` is optional, at most 8 entries, stored beside the code as the job output `detail`; `provider` is the worker's provider name (lower case letters, digits and underscore, 1 to 32 characters); `outcome` is one value of `FailureOutcome` in `core/kata_core/jobs/failure.py` (`not_configured`, `class_not_allowed`, `skipped`, `no_vision`, `timeout`, `unreachable`, `model_error`, `no_cloud_key`, `unavailable`) | 204 | 404 job not found or not leased by the caller; 422 an unknown `error` code, more than 8 `detail` entries, a bad `provider` or an `outcome` outside `FailureOutcome` |
| POST | `/jobs/{job_id}/output` | bearer | `{"output": {...}}` (JSON object) | 204; runs the kind's output hook in the same transaction | 404 job not found or not leased by the caller; 413 output above `[jobs] max_output_bytes`; 422 the job kind has no output hook (nothing stored) |
| GET | `/jobs/{job_id}/usage?lease_expires_at=` | bearer (machine token, or an interactive token of the job's owner); `lease_expires_at` optional, the lease the caller holds | none | 200 `{"day": "YYYY-MM-DD", "micro_usd": int, "calls": int}` (UTC day, the job owner's spend; the owner comes from the leased job row) | 404 job not found, not leased, lease mismatch, or an interactive caller who does not own it |
| POST | `/jobs/{job_id}/usage?lease_expires_at=` | bearer (same callers as the GET) | `{"micro_usd": int}` (>= 0), added to the job owner's row for today | 204 | 404 same as the GET; 422 negative or non-integer `micro_usd` |
| GET | `/jobs/{job_id}/document/file?lease_expires_at=` | bearer (machine token with `jobs.output`, or an interactive token of the job's owner); `lease_expires_at` optional | none | 200 the stored document bytes with the stored media type (the document id comes from the leased job's payload) | 404 job not found, not leased, lease mismatch, not the caller's, or the job has no document or it is gone |
| GET | `/jobs/{job_id}` | bearer | none | 200 `{"status": str, "topic": {"id", "category", "label"} or null, "known": bool or null, "output": object or null}` | 404 job not found |
| POST | `/relay/calls` | machine token only | `{"user_id": int, "request": str (a JSON chat body with messages and max_tokens, no model), "kind": "relay.chat" or "relay.cloud" (optional, default "relay.chat")}` | 200 `{"id": int}` | 413 request over `[relay] max_request_bytes`; the worker's token only |
| GET | `/relay/calls/{job_id}?user_id=N` | machine token only | query: `user_id` | 200 `{"status": str, "output": object or null}` | 404 call not found for that user; the worker's token only |
| GET | `/relay/presence?user_id=N&kind=K` | machine token only | query: `user_id`; `kind` optional, `relay.chat` (default) or `relay.cloud` | 200 `{"polled_recently": bool}`, for that kind only | |
| GET | `/relay/next?target=T&format=2` | user token only | `target` required, repeatable, each `local` or `cloud`; `format=2` required; each target asked records a poll | 200 `{"id": int, "lease_expires_at": datetime or null, "request": str, "kind": "relay.chat" or "relay.cloud", "target": "local" or "cloud"}`; `request` is the stored NeutralRequest JSON; the `kind` is the lease's own kind | 204 no relay call waiting for the caller under those targets; the add-on's token only; 400 without `format=2`, with a message to update the add-on; 422 `target` missing, or `target` with `kind` |
| POST | `/relay/{job_id}/result?lease_expires_at=T` | user token only | `{"result": NeutralResult}` (contract v2) | 204; a v2 result's advisory `usage` is recorded for the owner's day in the same transaction | 400 a body with the removed `answer` string, with a message to update the add-on; 413 answer over `[relay] max_answer_bytes`; 409 call not leased to the caller under that lease, or already answered; 422 no `result` key |
| POST | `/relay/{job_id}/fail?lease_expires_at=T` | user token only | `{"reason": str}` (one of `model_error`, `model_rejected`, `timeout`, `refused`, `no_key`, `auth`, `no_engine`, `secret_blocked`; `model_rejected` is the local server refusing the model with a 400 or 404; `no_engine` means no local model and no cloud engine can answer; `secret_blocked` means the text holds a secret the cloud engine will not receive) | 204 | 409 call not leased to the caller under that lease; 422 reason outside that list |
| POST | `/v1/courses` | bearer, `trainer` feature | `{"concept_ids": [int, ...] \| null, "title": str = "", "learning_rung": int 0..3 \| null}`; `learning_rung` null takes `trainer.learning_start_rung` | 202 course fields plus `"job_id"` | 409 `course_limit` at `[trainer] max_courses_per_user` (any status counts); 409 `course_name_taken` for a title the user already has (case, spaces and ends ignored); 422 `course_title_empty` for an empty or whitespace title; 422 the gap rule finds nothing to study, or a named concept is not visible to the caller |
| GET | `/v1/courses?limit=50&before_id=N` | bearer, `trainer` feature | query: `limit` 1..100 (default 50), `before_id` optional | 200 `{"items": [course, ...], "next_before_id": int \| null, "limit": int, "total": int}`, newest first; `limit` is the course limit (0 means unlimited), `total` counts all the caller's courses | 422 `limit` outside 1..100; `next_before_id` is null unless the page is full |
| GET | `/v1/courses/{course_id}` | bearer, `trainer` feature | none | 200 course: `{"id", "title", "status", "concept_ids", "error", "created_at", "updated_at", "version"}`; `version` is an int, 1 when created and +1 per regenerate (same as `CourseOut` in [docs/openapi.json](openapi.json)) | 404 course not found or not the caller's |
| DELETE | `/v1/courses/{course_id}` | bearer, `trainer` feature | none | 204 | 404 course not found or not the caller's |
| GET | `/v1/courses/{course_id}/regenerate-preview` | bearer, `trainer` feature | none | 200 `{"carried": [item], "added": [item], "dropped": [item]}`, item `{"id", "label", "state", "mastery"}` (`state` new, learning, known or `missing`; `mastery` is a float 0..1, 0.0 when the concept has no score); nothing is written | 404 course not found or not the caller's |
| POST | `/v1/courses/{course_id}/regenerate` | bearer, `trainer` feature | none | 202 course fields plus `"job_id"`; same course id, no new course row | 404 course not found or not the caller's; 409 `course_busy` while queued, generating or building; 422 `nothing_to_study` when no concept is left |
| POST | `/v1/lists` | bearer | `{"name": str}` | 200 `{"id", "name", "item_count"}` | 409 list name already taken; 422 blank name |
| GET | `/v1/lists` | bearer | none | 200 list of `{"id", "name", "item_count"}`, in name order | |
| GET | `/v1/lists/concept/{concept_id}` | bearer | none | 200 list of `{"id", "name", "item_count"}`: the caller's lists that hold the concept | 404 concept not visible to the caller |
| PATCH | `/v1/lists/{list_id}` | bearer | `{"name": str}` | 200 `{"id", "name", "item_count"}` | 404 list not found or not the caller's; 409 name taken; 422 blank name |
| DELETE | `/v1/lists/{list_id}` | bearer | none | 204; deletes the list and its items, courses made from it are kept | 404 list not found or not the caller's |
| POST | `/v1/lists/{list_id}/concepts` | bearer | `{"concept_ids": [int, ...]}` (at least one id) | 200 `{"added": int}`; re-adding is not an error | 404 list not found or not the caller's; 422 a concept is unknown or not visible (nothing added) |
| POST | `/v1/lists/{list_id}/topics/{topic_id}` | bearer | none | 200 `{"added": int}`: every concept of the topic | 404 list or topic not found or not the caller's |
| DELETE | `/v1/lists/{list_id}/concepts/{concept_id}` | bearer | none | 204 | 404 concept not in the list, or list not the caller's |
| POST | `/v1/lists/{list_id}/course` | bearer, `trainer` feature | `{"title": str, "learning_rung": int 0..3 \| null}` | 202 course fields plus `"job_id"`; the list is kept | 404 list not found or not the caller's; 422 list has no concepts, a concept is not visible, or the title is empty; other course errors as `POST /v1/courses` |
| POST | `/v1/tracks/{track_id}/goals` | bearer, `planning` feature | `{"name": str, "deadline": date \| null}` | 201 goal: `{"id", "track_id", "name", "deadline", "created_at", "known", "total", "progress", "velocity_per_day", "pace", "projected_finish"}` | 404 track not found or not the caller's |
| GET | `/v1/tracks/{track_id}/goals` | bearer, `planning` feature | none | 200 list of goal (same shape as above) | 404 track not found or not the caller's |
| GET | `/v1/tracks/goals?track_ids=1,2` | bearer, `planning` feature | query: `track_ids` comma-separated positive integers, distinct, at most 50 | 200 `{"goals": {"<track_id>": [goal, ...]}}`, goal shape as above | 422 non-integer or out-of-range id, or more than 50 ids; a track that is missing or not the caller's is omitted, never 404 |
| DELETE | `/v1/tracks/{track_id}/goals/{goal_id}` | bearer, `planning` feature | none | 204; deletes the goal with its sources and concept links | 404 goal not on the track or not the caller's |
| GET | `/v1/tracks/{track_id}/goals/{goal_id}/sources` | bearer, `planning` feature | none | 200 list of source `{"id", "goal_id", "kind", "label", "body", "added_at"}`, newest first | 404 goal not on the track |
| POST | `/v1/tracks/{track_id}/goals/{goal_id}/sources` | bearer, `planning` feature | `{"kind": "text" \| "file" \| "page", "label": str, "body": str, "concept_ids": [int, ...] = []}` | 201 `{"id", "goal_id", "kind", "label", "body", "added_at"}`; nothing stored when a concept is unknown or private | 404 goal not on the track; 422 unknown or private concept |
| DELETE | `/v1/tracks/{track_id}/goals/{goal_id}/concepts/{concept_id}` | bearer, `planning` feature | none | 204 | 404 goal not on the track |
| POST | `/v1/tracks/{track_id}/goals/{goal_id}/list` | bearer, `planning` feature | `{"name": str}` | 201 `{"id", "name", "item_count"}`: a new list of the goal's concepts that are not known | 404 goal not on the track; 409 name taken; 422 blank name |
| POST | `/v1/tracks/{track_id}/source-reads` | bearer, `planning` feature | `{"body": str}` (source text, at most 30000 characters) | 202 `{"job_id": int}`; poll `GET /jobs/{id}` for the rows; see [source-read.md](source-read.md) | 404 track not found or not the caller's; 413 body over 30000 characters; 422 body blank. Nothing is queued on a refusal |
| GET | `/v1/courses/{course_id}/progress` | bearer, `trainer` feature | none | 200 `{"revision": int, "doc": {...}}`, with `ETag: "<revision>"` | 404 course not found or not the caller's |
| PUT | `/v1/courses/{course_id}/progress[?import=1]` | bearer, `trainer` feature; `If-Match: "<revision>"` required | progress document JSON object; `?import=1` stores it and writes no evidence (`evidence_written` 0) | 200 `{"revision", "evidence_written", "skipped_items"}`, with `ETag` | 428 no `If-Match`; 400 `If-Match` not a revision number or body malformed; 413 above `[trainer] max_progress_bytes`; 412 revision mismatch, body `{"revision", "doc"}` holds the current document; 409 course not ready; 404 course not found or not the caller's |
| PATCH | `/v1/courses/{course_id}/progress` | bearer, `trainer` feature; `If-Match: "<revision>"` required | delta: `{"items": {"<item_id>": {"ok", "bad"}}}`, other keys replace stored keys | 200 `{"revision", "evidence_written", "skipped_items"}`, with `ETag` | same as PUT; 412 also when no document is stored yet, body `{"revision": 0, "doc": null}`: PUT first |
| POST | `/v1/syllabi` | bearer, `syllabus` feature | `{"title": str, "text": str}` | 201 syllabus with its modules and triage; 202 `{...syllabus, "job_id": int}` when `[syllabus] model_extract` is on and the parser found no structure (queues `syllabus.extract`) | 413 text over `[syllabus] max_bytes`; 422 blank text or parse error |
| GET | `/v1/syllabi?limit=50&before_id=N` | bearer, `syllabus` feature | query: `limit` 1..100 (default 50), `before_id` optional | 200 `{"items": [{"id", "title", "status", "created_at", "module_count"}], "next_before_id": int \| null}`, newest first | 422 `limit` outside 1..100; `next_before_id` is null unless the page is full |
| GET | `/v1/syllabi/{syllabus_id}` | bearer, `syllabus` feature | none | 200 syllabus: `{"id", "title", "status", "created_at", "modules": [{"id", "position", "title", "triage", "action", "effort_minutes"}]}` | 404 syllabus not found or not the caller's |
| DELETE | `/v1/syllabi/{syllabus_id}` | bearer, `syllabus` feature | none | 204 | 404 syllabus not found or not the caller's |
| POST | `/v1/tracks` | bearer, `planning` feature | `{"name": str, "deadline": date, "priority": int = 0, "items": [item, ...] = []}`; item: `module_id` int or `label` + `minutes` int, `action` str = `learn` | 201 track; journal `plan.track_changed` (`change` `created`) | 422 invalid body, or an item `module_id` not in the caller's syllabus |
| GET | `/v1/tracks?limit=50&before_id=N` | bearer, `planning` feature | query: `limit` 1..100 (default 50), `before_id` optional | 200 `{"items": [track, ...], "next_before_id": int \| null}`, newest first | 422 `limit` outside 1..100; `next_before_id` is null unless the page is full |
| GET | `/v1/tracks/{track_id}` | bearer, `planning` feature | none | 200 track: `{"id", "name", "deadline", "priority", "status", "items": [{"position", "module_id", "label", "action", "minutes"}], "created_at", "updated_at"}` | 404 track not found or not the caller's |
| PATCH | `/v1/tracks/{track_id}` | bearer, `planning` feature | any of `name`, `deadline`, `priority`, `status` (`active`, `paused`, `dropped`), `items` (replaces all items; same item shape as POST) | 200 track; journal `plan.track_changed` (`change` `updated`) | 404 track not found or not the caller's; 422 invalid body or foreign module |
| DELETE | `/v1/tracks/{track_id}` | bearer, `planning` feature | none | 204; deletes the track with its items and points; journal `plan.track_changed` (`change` `deleted`) | 404 track not found or not the caller's |
| POST | `/v1/tracks/{track_id}/decision-points` | bearer, `planning` feature | `{"after_position": int >= 0, "due_on": date}` | 201 point: `{"id", "track_id", "after_position", "due_on", "status", "choice", "target_track_id", "decided_at", "created_at"}`; no journal entry | 404 track not found or not the caller's; 422 invalid body |
| POST | `/v1/decision-points/{point_id}/decide` | bearer, `planning` feature | `{"choice": "continue" \| "switch" \| "drop", "target_track_id": int \| null}` | 200 point (same shape as above); journal `plan.decision` with `point_id`, `choice`, `target_track_id`, in the same transaction as the track change | 404 point missing, not the caller's, already decided, or a switch target that is not the caller's track; 422 unknown `choice` |
| GET | `/v1/plan/budget` | bearer, `planning` feature | none | 200 `{"minutes_per_week": int \| null}`; null when no budget is set | |
| PUT | `/v1/plan/budget` | bearer, `planning` feature | `{"minutes_per_week": int >= 0}` | 200 `{"minutes_per_week": int}`; journal `plan.budget_changed` | 422 negative or non-integer minutes |
| GET | `/v1/plan` | bearer, `planning` feature | none | 200 `{"tracks": [{"track_id", "allocated": [{"position", "minutes"}], "deferred": [int]}]}`: per track, the placed items and the deferred item positions; no journal entry | |
| GET | `/marks` | bearer | none | 200 list of `{"topic_id", "category", "topic", "status"}` | |
| PUT | `/marks/{topic_id}` | bearer | `{"status": "known"}` | 200 `{"topic_id", "category", "topic", "status"}` | 404 topic not found |
| DELETE | `/marks/{topic_id}` | bearer | none | 204 | 404 mark not found |
| POST | `/concepts` | bearer | `{"topic_id": int, "label": str}` | 200 `{"id", "topic_id", "label"}` | 404 topic not found |
| GET | `/concepts/marks` | bearer | none | 200 list of `{"concept_id", "label", "state", "evidence", "created_at", "updated_at"}` | |
| PUT | `/concepts/{concept_id}/mark` | bearer | `{"state": "known" \| "learning" \| "new", "evidence": str = ""}` | 200 `{"concept_id", "label", "state", "evidence", "created_at", "updated_at"}` | 404 concept not found; 422 unknown state |
| DELETE | `/concepts/{concept_id}/mark` | bearer | none | 204 | 404 mark not found |
| GET | `/concepts/sorted?sort=name\|added\|viewed\|relevance&order=asc\|desc` | bearer | query: `sort` (default `name`), `order` (default `asc`) | 200 list of `{"concept_id", "label", "state", "added_at", "last_viewed_at", "relevance"}`, ignored concepts left out | 422 unknown `sort` or `order` |
| POST | `/concepts/block-state` | bearer | `{"concept_ids": [int, ...]}` (at least one id) | 200 `{"state": "new" \| "learning" \| "known" \| "mixed"}` | 404 a concept is not visible to the caller; 422 empty list |
| POST | `/concepts/{concept_id}/viewed` | bearer | none | 204 (stamps `last_viewed_at`) | 404 concept not found |
| POST | `/concepts/{concept_id}/aliases` | bearer | `{"alias": str}` (at least one character) | 200 `{"id", "concept_id", "alias", "private": true}` | 404 concept not found; 409 alias already exists |
| GET | `/concepts/{concept_id}/aliases` | bearer | none | 200 list of `{"id", "concept_id", "alias", "private"}`: shared aliases and the caller's own | 404 concept not found |
| PUT | `/concepts/{concept_id}/definition` | bearer | `{"definition": str}` | 204 | 404 concept not found |
| GET | `/concepts/ignored` | bearer | none | 200 list of `{"concept_id", "label"}`, ordered by concept id | |
| PUT | `/concepts/{concept_id}/ignore` | bearer | none | 204 (marks are kept) | 404 concept not found |
| DELETE | `/concepts/{concept_id}/ignore` | bearer | none | 204 | 404 concept not ignored |
| DELETE | `/concepts/{concept_id}` | bearer | none | 204 (removes the concept with its marks, aliases and ignore rows) | 404 concept not found; 403 shared concept |
| GET | `/v1/review/tree` | bearer | query: `q` (name substring), `state` (repeatable: `new`, `learning`, `known`), `ids` (comma list of concept ids; empty `ids` names no concept) | 200 list of `{"area", "counts": {"new", "learning", "known"}, "topics": [{"topicId", "topic", "counts"}]}`: the caller's visible concepts under the filters | 422 `ids` not a comma list of integers |
| GET | `/v1/learn/courses/{course}/topic-stats` | bearer (interactive user; a machine token gets 403) | none | 200 `{"groups": {group: "new" \| "learning" \| "known"}}`, the learn platform counts mapped by [core/kata_core/learn/status_map.py](../core/kata_core/learn/status_map.py) ([docs/modules/core.md](modules/core.md)); the learner id sent upstream is the caller's OIDC `sub` | 404 learn integration off (`[learn_api] base_url` empty), user has no learn identity, or learn course not found; 504 learn platform did not answer; 502 other learn failure or a bad payload shape; learn error codes in `PASS_THROUGH` pass through |
| GET | `/v1/review/concepts` | bearer | query: `q`, `state` and `ids` as above; `sort` (`name`, `added`, `viewed`, `relevance`; default `name`), `order` (`asc`, `desc`; default `asc`) | 200 list of `{"concept_id", "label", "state", "added_at", "last_viewed_at", "relevance"}` | 422 bad `sort`, `order` or `ids` |
| GET | `/scan/classification?page_key=` | bearer | query: `page_key` (the page URL without fragment) | 200 `{"area_id", "topic_id", "area", "topic", "candidates": [{"topic_id", "area", "topic"}]}`; candidates with no visible topic are dropped | 404 no classification for the page, or its topic is not visible |
| POST | `/scan/choice` | bearer | `{"topic_id": int, "word": str (1..200 chars), "concept_id": int}` | 204 (remembers the concept for the word in the topic) | 404 topic or concept not visible; 422 concept not in the topic |
| POST | `/scan/reassign` | bearer | `{"topic_id": int, "word": str, "from_concept_id": int, "to_concept_id": int}` | 204 (moves the word to the other concept, teaches the alias, remembers the choice; marks unchanged) | 404 topic or concept not found; 422 concept not in the topic |
| GET | `/scan/overview?topic_id=` | bearer | query: `topic_id` | 200 `{"topicId", "area", "topic", "counts": {"new", "learning", "known"}, "concepts": [{"conceptId", "label", "state"}]}`; ignored concepts left out | 404 topic not found or not visible |
| POST | `/lesson-check` | bearer | `{"concept_ids": [int, ...]}` (at least one id) | 200 `{"results": [{"concept_id", "label", "state", "source", "evidence"}]}`, in input order | 404 a concept is not visible to the caller (nothing partial); 422 empty or non-integer list |
| POST | `/summary` | bearer | `{"url": str (1 to 2000 chars), "text": str (at least 1 char)}` | 200 `{"status": "done", "summary": str}` when cached for (url, text hash); 202 `{"id": int}` when a `page.summary` job is queued | 413 text above `[summary] max_text_chars`; 422 text holds a prompt marker |
| GET | `/summary?url=&text_sha256=` | bearer | query: `url` (1 to 2000 chars), `text_sha256` (exactly 64 chars) | 200 `{"summary": str}` | 404 no summary cached for the pair |
| GET | `/jokes/next` | bearer | none | 200 `{"text": str, "source_id": str, "attribution": str, "licence_name": str, "licence_url": str}`; marks the joke served and queues a refill for the caller | 404 `jokes disabled` when `[jokes] enabled` is false; 404 `no joke cached` when the cache is empty (the refill still runs) |
| GET | `/jokes/sources` | bearer | none | 200 list of `{"id", "attribution", "licence_name", "licence_url"}` for the enabled sources, in list order; `[]` when disabled | |
| POST | `/reader/documents` | bearer; body is the raw file, `Content-Type` `application/pdf`, `image/png`, `image/jpeg` or `image/webp` | 202 `{"id": int (the job id), "document_id": int}`; queues `reader.extract` | 409 `reader_disabled` while `[reader] enabled` is off (checked before the body is read); 415 other type; 413 body above `[reader] max_file_bytes`; 400 magic bytes do not match the type. A refusal stores nothing |
| GET | `/reader/documents/{document_id}` | bearer | none | 200 `{"status": "queued" \| "done" \| "failed", "page_count": int \| null, "text": str \| null, "error": str \| null}` | 404 document not found or not the caller's |
| GET | `/reader/documents/{document_id}/file` | bearer (the worker uses it to fetch the bytes) | none | 200 the stored bytes with the stored media type | 404 document not found, not the caller's, or its content already removed |
| POST | `/usage` | bearer | `{"micro_usd": int}` (>= 0) | 204 | 422 negative or non-integer `micro_usd` |
| GET | `/usage` | bearer | none | 200 `{"day": "YYYY-MM-DD", "micro_usd": int, "calls": int, "addon": [{"model", "input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "calls"}]}` (UTC day; `micro_usd` and `calls` count server-key spend only; `addon` lists the add-on's token usage per model for the day, `[]` when none) | zeros and an empty `addon` list when nothing recorded |
| GET | `/v1/journal?limit=50&before_id=N` | bearer | query: `limit` 1..200 (default 50), `before_id` optional | 200 `{"items": [{"id", "kind", "detail", "created_at"}], "next_before_id": int \| null}`, newest first | 422 `limit` outside 1..200; `next_before_id` is null unless the page is full |
| POST | `/v1/events` | bearer | `{"events": [raw event, ...]}` (at most 100, see Events) | 200 `{"results": [{"event_id", "status", "reason"}], "messages": [message, ...]}`, results in input order | 422 more than 100 events or body not in that shape; a bad event is reported in `results` and never fails the batch |
| GET | `/v1/messages` | bearer | none | 200 `{"messages": [message, ...]}`, oldest first, at most 50 | |
| GET | `/v1/health/deep` | none | none | 200 `{"status": "ok", "checks": {"db", "migrations"}}` | 503 `{"status": "fail", "failed": [...], "checks"}` when the database is unreachable or migrations are pending |
| GET | `/capabilities` | none | none | 200 capabilities document, schema 2 (`models`, `fits_together`, `loaded_now`) | not a core route: served by the model host info service at `[modelhost] info_url` (default `http://127.0.0.1:11435`); the worker reads it, see [worker](modules/worker.md) |
| POST | `/mcp` | bearer, `mcp` scope | one JSON-RPC 2.0 message (see MCP below) | 200 JSON-RPC reply; 204 for a valid notification (no `id`) | 401 missing, invalid or revoked token, or an `api` token; 200 with JSON-RPC error `-32700` for bad JSON |
| POST | `/exam-mode/sessions` | bearer | `{"site_host"?: str}` | 200 session JSON with `idle_timeout_seconds`: the caller's open session, or a new one | an open session that has gone idle ends first (lazy idle end) |
| GET | `/exam-mode/sessions/{session_id}` | bearer | none | 200 session JSON | 404 another user's id or an unknown id |
| POST | `/exam-mode/sessions/{session_id}/end` | bearer | none | 200 session JSON; idempotent, an ended session answers 200 unchanged | 404 another user's id or an unknown id |
| POST | `/exam-mode/sessions/{session_id}/result` | bearer | `{"result_date", "passed", "score", "picked_topic_ids"}` (score capped) | 200 session JSON with the result | 404 another user's id or an unknown id; 422 score over the cap |
| POST | `/exam-mode/sessions/{session_id}/signals` | bearer | `{"position", "question", "choices", "picked"}` (question at most `max_question_chars`) | 202 `{"position", "status"}` queued; 200 `{"position", "recorded": false}` when the position is already recorded | 404 another user's id or an unknown id; 409 session ended; 422 question over `max_question_chars`; 503 lane full (row `failed`); the question text is never logged or returned |
| GET | `/exam-mode/analysis/next` | bearer | none | 200 `{"ticket", "session_id", "position", "question", "choices", "picked"}` (leases the oldest queued question for `analysis_lease_seconds`) | 204 when the lane is empty |
| POST | `/exam-mode/analysis/{ticket}/output` | bearer | `{"topic", "concepts", "outcome"}` (the model reply, parsed and matched) | 204; the signal row is `analysed` with derived columns only, and the ticket is completed | 404 unknown ticket; 422 a bad body (the signal is `failed` and the item is dropped) |
| POST | `/exam-mode/analysis/{ticket}/fail` | bearer | none | 204; the item is retried once, then the signal row is `failed` | 404 unknown ticket |
| GET | `/exam-mode/analysis/{ticket}/usage` | bearer | none | 200 `{"day": "YYYY-MM-DD", "micro_usd": int, "calls": int}` (UTC day, the question owner's spend) | 404 unknown ticket, or a ticket leased to another user |
| POST | `/exam-mode/analysis/{ticket}/usage` | bearer | `{"micro_usd": int}` (>= 0), added to the question owner's row for today | 204 | 404 unknown ticket, or a ticket leased to another user; 422 negative or non-integer `micro_usd` |
| GET | `/exam-mode/sessions/{session_id}/proposals` | bearer | none | 200 list of `{"key", "concept_id", "topic_id", "name", "decision"}`; `decision` is null until a confirm or dismiss | 404 another user's id or an unknown id; 409 session still open (a lazily idle session ends first) |
| POST | `/exam-mode/sessions/{session_id}/proposals/confirm` | bearer | `{"key", "topic_id"?}` | 200 `{"decision", "concept_id"}`; a repeat call returns the stored decision | 404 another user's id or an unknown id; 409 session still open; 422 a name proposal without `topic_id` |
| POST | `/exam-mode/sessions/{session_id}/proposals/dismiss` | bearer | `{"key"}` | 200 `{"decision", "concept_id"}`; a repeat call returns the stored decision | 404 another user's id or an unknown id; 409 session still open |
| GET | `/exam-mode/rules` | bearer | none | 200 `{"version", "rules": [{"id", "container", "option", "question", "picked"}]}` read from the rules file on each call | 503 `{"detail": "exam rules unavailable"}` when the file cannot be read or fails its checks; the body does not name the file |
| POST | `/exam-mode/sessions/{session_id}/pages` | bearer | `{"text"}` (page text, at most `max_page_chars`) | 202 `{"status", "queued"}`; `queued` false and nothing queued when `[targets] exam_analyse` is "cloud" | 404 another user's id or an unknown id; 409 session ended; 413 page over `max_page_chars`; 503 lane full |
| POST | `/exam-mode/import` | bearer | raw UTF-8 text of the exam file (at most `max_import_chars` bytes) | 202 `{"ticket", "status"}`; the preview is built by the worker and held in RAM; nothing is written to a table | 413 file over the cap, by Content-Length or as streamed; 422 body not UTF-8; 503 preview store or lane full |
| GET | `/exam-mode/import/{ticket}` | bearer | none | 202 while pending; 200 with the preview (questions the owner can keep) when ready | 404 another user's ticket or an unknown one; 410 preview past `preview_ttl_seconds` |
| POST | `/exam-mode/import/{ticket}/confirm` | bearer | `{"positions": [int]}` (kept questions, unique, inside the preview) | 200 `{"session_id"}` (a finished session written from the kept questions); a repeat call returns the same id | 404 another user's ticket or an unknown one; 409 preview pending, or an exam session is open; 410 preview expired; 422 positions empty, repeated or outside the preview |

The relay routes never share a token kind: the worker's machine token cannot call `/relay/next`, and the add-on's user token cannot enqueue or read a call as the worker. `lease_expires_at` is the value `/relay/next` returned, echoed back so an answer or failure only lands on the lease the add-on holds. A call that is not answered within `[relay] timeout_seconds` (210) gives up on the caller's side; the add-on posts its answer within its own budget of 195 s, so the local call and the cloud fallback fit inside the lease. The relay adds no route that returns a URL to the add-on. The full schema is in [docs/openapi.json](openapi.json).

Relay contract v2 (`?target=` with `format=2`):

- `NeutralRequest` is `{"v": 2, "target": "local" or "cloud", "task_class", "system", "user", "images": [{"media_type", "data"}], "temperature", "max_tokens"}`. It names no model, provider or URL, and an extra key is refused.
- `NeutralResult` is `{"v": 2, "engine": "local" or "cloud", "text", "usage"}`. `usage` is `{"input_tokens", "output_tokens", "model"}` or null. Usage is advisory: the core records it for the call owner's day (UTC) at result time, in the same transaction as the stored result, so a refused post records nothing.
- A failed call names its reason with `POST /relay/{job_id}/fail`; `no_engine` and `secret_blocked` are the reasons a v2 call can end with.
- The fail body is `{"reason", "rule"?, "found_in"?}`. `reason` is a fixed failure code. `rule` (optional) is a fixed secret rule name: `aws_access_key`, `github_token`, `private_key`, `password_assignment` or `high_entropy`. `found_in` (optional) is `system` or `user`, the prompt part where the finding sits. Both optional fields come from fixed vocabularies and never carry matched text; an extra field is a 422. A stored `rule` and `found_in` reach the owner's job `Details` beside the reason.
- The server holds no model key. Job outputs carry `engine` (`local` or `cloud`), never a provider or model name.

Notes:

- `GET /jobs/next` answers 204 when nothing is queued. The worker polls it; there is no push channel.
- `modelhost.up`, `modelhost.use`, `modelhost.measure` and `modelhost.status` are queued with `POST /jobs` and read back with `GET /jobs/{job_id}`. The worker posts `{ok, text[, capabilities]}` with `POST /jobs/{job_id}/output`; the hook checks it ([core/kata_core/modelhost/job_kinds.py](../core/kata_core/modelhost/job_kinds.py)) and `output` stays null until then ([core/kata_core/api/routes/jobs.py](../core/kata_core/api/routes/jobs.py)). Only the GPU-PC worker claims them.
- `known` in `GET /jobs/{job_id}` is computed from the caller's marks. The model only picks the topic.
- Page scan jobs (queued by the extension, answered by the worker, read back with `GET /jobs/{job_id}`):
  - `scan.classify` payload: `page_key`, `text` and `taxonomy`. When the payload carries `chunks` (the page heads), the worker sends heads only, not the page text, and the output adds `picks`: the ids of the chunks that teach, in the model's order, each id once. Unknown or non-integer picks are dropped; when none is left, every chunk id the request kept is the answer. Output: `areaId`, `topicId`, `area`, `topic`, `isNew`, `candidates`, plus `picks` for chunked pages.
  - `scan.extract` payload: `area_id`, `topic_id`, `blocks` ([`{id, text, block_hash}`]) and the optional `page_key`. `page_key` and `block_hash` are optional; a payload without them skips the per-block concept memory. The worker output carries `engine` (`local` or `cloud`) and no provider or model name. The stored result has `areaId`, `topicId` and `blocks`; each block has `blockId`, its `concepts`, and `skipped` with a reason when the block is not teachable. Concepts the owner must choose keep `conceptId` null and list their candidates.
  - A `scan.extract` block list over `[relay] max_chunk_bytes` is split into several worker requests; the output is one result for the whole job.
- A topic created with `private: false` (the default) is shared. A private topic and a private alias belong to the caller.
- Concept marks are a second layer under topics. `state` is `known`, `learning` or `new`; a concept is visible when its topic is visible and it is shared or owned by the caller. `GET /concepts/marks` lists only the caller's marks. Topic marks (`/marks`) are unchanged.
- A concept made through `POST /concepts` belongs to its creator. A repeated label under the same topic and owner hits the unique index; the route does not map that error to a 4xx yet.
- `POST /lesson-check` gives the state of each concept for the caller. `state` is `known`, `learning` or `abstain` from retrieval; a caller's mark gives its own state, which may be `new`. Retrieval never gives `new`: it cannot prove absence. `source` is `mark` when the caller's concept mark decides; then `evidence` is the mark's text. Otherwise `source` is `retrieval` and `evidence` is a list of `{"source_ref", "score"}` hits. An abstain has `source` `none` and `evidence` `[]`. The user id comes from the token, never from the body.
- `POST /v1/courses` queues the worker job `course.generate`. Its output hook stores the drafts and queues `course.publish`, which sends the course source to the learn platform and polls its build. The course `publish_state` (`draft`, `queued`, `building`, `ready` or `failed`) follows that job; `open_url` is set only when it is `ready`. Core builds no course itself. `DELETE /v1/courses/{course_id}` returns 204 after the local delete and queues a core-run `course.unpublish` job that deletes the course upstream by its stored learn id; the upstream call runs off the request, so its failure never changes the 204.
- A course title is unique per user after normalisation (lower case, trimmed, runs of whitespace as one space). The count and the insert run under a row lock on the user, so two creates cannot both pass the limit. Errors use `detail: {"code", "message"}`; the 404 stays plain text.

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
| PUT | /concepts/{concept_id}/definition | user |  | concept_id, authorization | ConceptDefinitionIn | 204 none | 403 concept is shared, so its owner alone edits it; 404 concept not visible to the caller; 422 Validation Error |
| DELETE | /concepts/{concept_id}/ignore | user |  | concept_id, authorization | none | 204 none | 404 caller does not ignore the concept; 422 Validation Error |
| PUT | /concepts/{concept_id}/ignore | user |  | concept_id, authorization | none | 204 none | 404 concept not visible to the caller; 422 Validation Error |
| DELETE | /concepts/{concept_id}/mark | user |  | concept_id, authorization | none | 204 none | 404 caller has no mark on the concept; 422 Validation Error |
| PUT | /concepts/{concept_id}/mark | user |  | concept_id, authorization | ConceptMarkIn | 200 ConceptMarkOut | 404 concept not visible to the caller; 422 unknown mark state |
| POST | /concepts/{concept_id}/viewed | user |  | concept_id, authorization | none | 204 none | 404 concept not visible to the caller; 422 Validation Error |
| GET | /exam-mode/analysis/next | user-or-machine:exam.analysis.next |  | import_items, authorization | none | 200 NextOut; 204 none | 422 Validation Error |
| POST | /exam-mode/analysis/{ticket}/fail | user-or-machine:exam.analysis.fail |  | ticket, authorization | none | 204 none | 404 unknown ticket, or a ticket leased to another user; 422 Validation Error |
| POST | /exam-mode/analysis/{ticket}/output | user-or-machine:exam.analysis.output |  | ticket, authorization | none | 204 none | 404 unknown ticket, or a ticket leased to another user; 422 bad reply body; the signal is marked failed and the item is dropped |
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
| POST | /exam-mode/sessions/{session_id}/result | user |  | session_id, authorization | ResultIn | 200 SessionOut | 404 another user's session id, or an unknown id; 422 score over the cap |
| POST | /exam-mode/sessions/{session_id}/signals | user |  | session_id, authorization | SignalIn | 200 SignalRepeatOut; 202 SignalAcceptedOut | 404 another user's session id, or an unknown id; 409 session ended; 422 question over max_question_chars; 503 analysis lane full; the row is marked failed |
| POST | /exams/import | user |  | authorization | none | 200 ExamOut | 413 the body is over [exams] max_import_bytes; 422 the payload is malformed, not UTF-8, or names a concept the caller cannot see |
| POST | /exams/{result_id}/confirm | user |  | result_id, authorization | kata_core__api__routes__exams__ConfirmIn | 200 ExamOut | 404 the result or a concept is not the caller's or not visible; 409 the result is not pending; 422 Validation Error |
| POST | /exams/{result_id}/dismiss | user |  | result_id, authorization | none | 200 ExamOut | 404 the result is not the caller's; 409 the result is not pending; 422 Validation Error |
| POST | /import | user |  | authorization | none | 200 ImportResponse | 413 body over [importing] max_bytes; 422 bad line or body not UTF-8; nothing changes |
| POST | /jobs | user |  | authorization | EnqueueRequest | 200 EnqueueResponse | 422 a modelhost kind whose payload its allow-list refuses |
| GET | /jobs/next | user-or-machine:jobs.pull |  | kind, authorization | none | 200 ClaimResponse; 204 none | 422 Validation Error |
| GET | /jobs/{job_id} | user |  | job_id, authorization | none | 200 JobStatusResponse | 404 job not found; 422 Validation Error |
| GET | /jobs/{job_id}/document/file | user-or-machine:jobs.output |  | job_id, lease_expires_at, authorization | none | 200 none | 404 job not found, not leased, lease mismatch, not the caller's, or the job has no document or it is gone; 422 Validation Error |
| POST | /jobs/{job_id}/fail | user-or-machine:jobs.fail |  | job_id, lease_expires_at, authorization | none | 204 none | 404 job not found or not leased by the caller; 422 an unknown error code, more than 8 detail entries, a bad provider or an outcome outside FailureOutcome |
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
| POST | /quiz/answer | user |  | authorization | AnswerIn | 200 AnswerOut | 404 the question, or the concept, is not visible to the caller; 422 the choice is not one of the question's choices |
| GET | /quiz/mini | user |  | limit, authorization | none | 200 list of QuestionOut | 422 Validation Error |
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
| GET | /scan/overview | user |  | topic_id, authorization | none | 200 ScanOverviewOut | 404 topic not visible to the caller; 422 Validation Error |
| POST | /scan/reassign | user |  | authorization | ReassignIn | 204 none | 404 topic or a concept not visible to the caller; 422 concept is not in the topic |
| GET | /summary | user |  | url, text_sha256, authorization | none | 200 SummaryOut | 404 no summary cached for (url, text_sha256); 422 Validation Error |
| POST | /summary | user |  | authorization | kata_core__api__routes__summary__PageIn | 200 SummaryDoneOut; 202 EnqueueResponse | 413 text over [summary] max_text_chars; 422 text holds a prompt marker |
| GET | /topics | user |  | authorization | none | 200 list of kata_core__api__routes__topics__TopicOut | 422 Validation Error |
| POST | /topics | user |  | authorization | TopicIn | 200 kata_core__api__routes__topics__TopicOut | 422 empty fields |
| POST | /topics/{topic_id}/aliases | user |  | topic_id, authorization | AliasIn | 200 AliasOut | 404 topic not found; 422 Validation Error |
| GET | /usage | user |  | authorization | none | 200 UsageReadOut | 422 Validation Error |
| POST | /usage | user |  | authorization | UsageIn | 204 none | 422 negative or non-integer `micro_usd` |
| GET | /v1/courses | user | trainer | limit, before_id, authorization | none | 200 CoursePageOut | 422 `limit` outside 1..100 |
| POST | /v1/courses | user | trainer | authorization | CourseIn | 202 CourseAcceptedOut | 409 `course_limit` at the limit, or `course_name_taken` for a title the user already has; 422 `course_title_empty`, the gap rule finds nothing to study, or a named concept is not visible to the caller |
| DELETE | /v1/courses/{course_id} | user | trainer | course_id, authorization | none | 204 none | 404 course not found or not the caller's; 422 Validation Error |
| GET | /v1/courses/{course_id} | user | trainer | course_id, authorization | none | 200 CourseOut | 404 course not found or not the caller's; 422 Validation Error |
| GET | /v1/courses/{course_id}/progress | user | trainer | course_id, authorization | none | 200 ProgressGetOut | 404 course not found or not the caller's; 422 Validation Error |
| PATCH | /v1/courses/{course_id}/progress | user | trainer | course_id, if-match, authorization | none | 200 none | 400 `If-Match` not a revision number, or body malformed; 404 course not found or not the caller's; 409 course not ready; 412 revision mismatch, or no document stored yet (revision 0, `doc` null): PUT first; 413 body above `[trainer] max_progress_bytes`; 422 Validation Error; 428 no `If-Match` header |
| PUT | /v1/courses/{course_id}/progress | user | trainer | course_id, import, if-match, authorization | none | 200 ProgressPutOut | 400 `If-Match` not a revision number, or body malformed; 404 course not found or not the caller's; 409 course not ready; 412 revision mismatch; the body's `revision` and `doc` hold the current document; 413 body above `[trainer] max_progress_bytes`; 422 Validation Error; 428 no `If-Match` header |
| POST | /v1/courses/{course_id}/regenerate | user | trainer | course_id, authorization | none | 202 CourseAcceptedOut | 404 course not found or not the caller's; 409 `course_busy` while the course is queued, generating or building; 422 `nothing_to_study` when no concept is left |
| GET | /v1/courses/{course_id}/regenerate-preview | user | trainer | course_id, authorization | none | 200 RegeneratePreviewOut | 404 course not found or not the caller's; 422 Validation Error |
| POST | /v1/decision-points/{point_id}/decide | user | planning | point_id, authorization | DecideIn | 200 PointOut | 404 the point is missing, not the caller's, decided, or the switch is bad; 422 unknown choice |
| POST | /v1/events | user-or-machine:events.ingest |  | authorization | EventsIn | 200 EventsOut | 404 machine token names a `user_sub` that no user has; 422 more than 100 events, body not in that shape, `user_sub` sent by an interactive token, or `user_sub` missing from a machine token |
| GET | /v1/health/deep | none |  | none | none | 200 DeepHealthOkOut | 503 the database is unreachable or migrations are pending |
| GET | /v1/journal | user |  | limit, before_id, authorization | none | 200 JournalPageOut | 422 `limit` outside 1..200 |
| GET | /v1/learn/courses/{course}/topic-stats | user |  | course, authorization | none | 200 object | 404 learn integration off (`[learn_api] base_url` empty), user has no learn identity, or learn course not found; 422 Validation Error; 502 other learn failure or a bad payload shape; 504 learn platform did not answer |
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
| GET | /v1/plan | user | planning | authorization | none | 200 PlanOut | 422 Validation Error |
| GET | /v1/plan/budget | user | planning | authorization | none | 200 BudgetOut | 422 Validation Error |
| PUT | /v1/plan/budget | user | planning | authorization | BudgetIn | 200 BudgetOut | 422 negative or non-integer minutes |
| GET | /v1/review/concepts | user |  | q, state, ids, sort, order, authorization | none | 200 list of ReviewConceptOut | 422 a bad sort or order, or an ids item that is not an integer |
| GET | /v1/review/tree | user |  | q, state, ids, authorization | none | 200 list of AreaOut | 422 ids is not a comma list of integers |
| GET | /v1/syllabi | user | syllabus | limit, before_id, authorization | none | 200 SyllabusPageOut | 422 limit outside 1..100 |
| POST | /v1/syllabi | user | syllabus | authorization | SyllabusIn | 201 SyllabusOut; 202 SyllabusOut | 413 text over [syllabus] max_bytes; 422 blank text or parse error |
| DELETE | /v1/syllabi/{syllabus_id} | user | syllabus | syllabus_id, authorization | none | 204 none | 404 syllabus not found or not the caller's; 422 Validation Error |
| GET | /v1/syllabi/{syllabus_id} | user | syllabus | syllabus_id, authorization | none | 200 SyllabusOut | 404 syllabus not found or not the caller's; 422 Validation Error |
| GET | /v1/tracks | user | planning | limit, before_id, authorization | none | 200 TrackPageOut | 422 limit outside 1..100 |
| POST | /v1/tracks | user | planning | authorization | TrackIn | 201 TrackOut | 422 an item names a module the caller cannot see (nothing is stored) |
| GET | /v1/tracks/goals | user | planning | track_ids, authorization | none | 200 GoalsBatchOut | 422 more than 50 ids, or an id that is not a positive integer |
| DELETE | /v1/tracks/{track_id} | user | planning | track_id, authorization | none | 204 none | 404 the track is missing or not the caller's; 422 Validation Error |
| GET | /v1/tracks/{track_id} | user | planning | track_id, authorization | none | 200 TrackOut | 404 the track is missing or belongs to another user; 422 Validation Error |
| PATCH | /v1/tracks/{track_id} | user | planning | track_id, authorization | TrackPatch | 200 TrackOut | 404 the track is missing or not the caller's; 422 an item names a module the caller cannot see (nothing is stored) |
| POST | /v1/tracks/{track_id}/decision-points | user | planning | track_id, authorization | PointIn | 201 PointOut | 404 the track is missing or belongs to another user; 422 invalid body |
| GET | /v1/tracks/{track_id}/goals | user | planning | track_id, authorization | none | 200 list of GoalOut | 404 the track is missing or not the caller's; 422 Validation Error |
| POST | /v1/tracks/{track_id}/goals | user | planning | track_id, authorization | GoalIn | 201 GoalOut | 404 the track is missing or belongs to another user; 422 Validation Error |
| DELETE | /v1/tracks/{track_id}/goals/{goal_id} | user | planning | track_id, goal_id, authorization | none | 204 none | 404 the goal is missing or not on the track; 422 Validation Error |
| DELETE | /v1/tracks/{track_id}/goals/{goal_id}/concepts/{concept_id} | user | planning | track_id, goal_id, concept_id, authorization | none | 204 none | 404 the goal is missing or not on the track; 422 Validation Error |
| POST | /v1/tracks/{track_id}/goals/{goal_id}/list | user | planning | track_id, goal_id, authorization | ListIn | 201 GoalListOut | 404 the goal is missing or not on the track; 409 the user already has a list with that name; 422 the list name is blank |
| GET | /v1/tracks/{track_id}/goals/{goal_id}/sources | user | planning | track_id, goal_id, authorization | none | 200 list of kata_core__api__routes__track_goals__SourceOut | 404 the goal is missing or not on the track; 422 Validation Error |
| POST | /v1/tracks/{track_id}/goals/{goal_id}/sources | user | planning | track_id, goal_id, authorization | kata_core__api__routes__track_goals__SourceIn | 201 kata_core__api__routes__track_goals__SourceOut | 404 the goal is missing or not on the track; 422 a concept id is unknown or private (nothing is stored) |
| POST | /v1/tracks/{track_id}/source-reads | user | planning | track_id, authorization | SourceReadIn | 202 SourceReadQueuedOut | 404 track not found or not the caller's; 413 body over 30000 characters; 422 body blank after strip |
<!-- END GENERATED: routes -->

## Events and messages

`POST /v1/events` ingests a batch of device events. `GET /v1/messages` returns the caller's pending messages on their own. The user and device ids come from the token, never from the body.

Batch: `events` is a list of at most 100 raw events. A longer list returns 422. Each raw event is an object with these fields:

- `event_id`: string, 1 to 64 characters. The pair (user, `event_id`) is unique.
- `type`: string. Known types are `terminal.command`, `terminal.error` and `editor.<name>` (a non-empty name after `editor.`).
- `occurred_at`: ISO 8601 string with a time zone offset.
- `payload`: JSON object.

Each event gets one result, in input order: `{"event_id", "status", "reason"}`. `event_id` is null when the raw event has no string `event_id`. `reason` appears only for `rejected`.

- `accepted`: the event is stored and goes to the policy.
- `duplicate`: the (user, `event_id`) pair is already stored. The payload is ignored; nothing is inserted.
- `rejected`: the event is refused. The checks run in this order, and the first failure is the reason:
  - `bad_envelope`: the raw event is not an object, a field is missing or has the wrong type, `event_id` length is outside 1..64, or `occurred_at` is not ISO 8601 with an offset.
  - `unknown_type`: `type` is not a known type.
  - `clock_skew`: `occurred_at` is more than `MAX_FUTURE_SKEW_SECONDS` 300 seconds after the server time. An event older than the server time is accepted here; the policy decides whether late events count.

Only accepted events reach the policy. Its decisions are queued as messages for the caller. A message has this shape: `{"id": int, "kind", "body": {"at": ISO 8601, "detail": object}, "created_at": ISO 8601}`. Decision kinds are `quiet_mark`, `nudge` and `stop`.

Piggyback: the `messages` in the `POST /v1/events` response are the caller's pending messages, delivered in that same response after the batch is ingested.

Delivery is at-most-once. Each message is returned once: when it is returned, its `delivered_at` is set, and it is never sent again. `GET /v1/messages` and the piggyback both take up to 50 pending messages, oldest first. For each delivered message the server writes one journal entry of kind `message_delivered` with detail `{"message_id", "kind"}`; `GET /v1/journal` shows these entries.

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
