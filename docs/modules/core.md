---
paths: [core/]
summary: Python/FastAPI core - HTTP API, auth tokens, skill-list import, tagging job queue, Postgres storage
---
# core

## Purpose
Single source of truth for the knowledge model, taxonomy and marks. Exposes the HTTP API that clients and workers use. Stores everything in Postgres; every personal row carries a user id. Package `kata_core` lives in `core/kata_core/`; schema in `core/migrations/`.

## Public surface
HTTP routes are listed in [docs/api.md](../api.md) (Routes table). Code entry points:
- [core/kata_core/api/app.py](../../core/kata_core/api/app.py) `create_app(cfg)` - FastAPI factory. Launcher: `python -m kata_core` ([core/kata_core/__main__.py](../../core/kata_core/__main__.py) runs `uvicorn.run(create_app(cfg))`).
- [core/kata_core/api/latency.py](../../core/kata_core/api/latency.py) `mount_latency_log(app)` (called by `create_app`, [core/kata_core/api/app.py](../../core/kata_core/api/app.py):18) - ASGI middleware `LatencyLogMiddleware` ([core/kata_core/api/latency.py](../../core/kata_core/api/latency.py):28) logging one line per HTTP request: method, route template (never the raw path), status, `server_ms`, `wait_ms` (always 0 for now).
- [core/kata_core/api/routes/__init__.py](../../core/kata_core/api/routes/__init__.py) `include_routers(app)` - includes every module that defines `router`.
- [core/kata_core/api/deps.py](../../core/kata_core/api/deps.py) `get_cfg`, `get_conn`, `get_registry`, `require_feature(name)` (404 `feature disabled: <name>` when `[<name>] enabled` is off), `get_validator`, `current_user` - request dependencies.
- [core/kata_core/api/routes/auth.py](../../core/kata_core/api/routes/auth.py) `GET /me` (the only auth route; sign-in is OIDC).
- [core/kata_core/api/routes/oidc_settings.py](../../core/kata_core/api/routes/oidc_settings.py) `extension_settings` - `GET /v1/oidc/extension-settings` (no bearer; 200 `{issuer, client_id}` from `[oidc] issuer` and `extension_client_id`, 503 when either is unset).
- [core/kata_core/api/routes/concepts.py](../../core/kata_core/api/routes/concepts.py) `POST /concepts`, `GET /concepts/marks`, `PUT /concepts/{id}/mark`, `DELETE /concepts/{id}/mark`; request models `ConceptIn`, `ConceptMarkIn`.
- [core/kata_core/api/routes/importing.py](../../core/kata_core/api/routes/importing.py) `POST /import`.
- [core/kata_core/api/routes/jobs.py](../../core/kata_core/api/routes/jobs.py) `POST /jobs`, `GET /jobs/next` (`?kind=` repeatable, default `tag`), `POST /jobs/{id}/result`, `POST /jobs/{id}/output` (`report_output`; 413 above `[jobs] max_output_bytes`), `POST /jobs/{id}/fail`, `GET /jobs/{id}`.
- [core/kata_core/api/routes/job_usage.py](../../core/kata_core/api/routes/job_usage.py) `GET /jobs/{job_id}/usage` (`read_job_usage`), `POST /jobs/{job_id}/usage` (`record_job_usage`, 204); `caller_owner_or_404` resolves the job owner from the leased job row.
- [core/kata_core/api/routes/job_document.py](../../core/kata_core/api/routes/job_document.py) `GET /jobs/{job_id}/document/file` (`read_job_document_file`); the document id comes from the job payload, never the request.
- [core/kata_core/api/routes/courses.py](../../core/kata_core/api/routes/courses.py) router `/v1/courses` (gated by `require_feature("trainer")`): `POST /v1/courses` (202; picks gaps or explicit concepts, enqueues `course.generate`; 409 at `[trainer] max_courses_per_user` or on a taken title, 422 on an empty title), `GET /v1/courses` (paged, `before_id`; reports `limit` and `total`), `GET /v1/courses/{course_id}`, `DELETE /v1/courses/{course_id}` (204; with the learn integration on and a stored learn id, enqueues a `course.unpublish` job for the upstream delete, core/kata_core/api/routes/courses.py:445). `CourseOut` ([core/kata_core/api/routes/courses.py](../../core/kata_core/api/routes/courses.py)) carries `version` (int, 1 when created, +1 per regenerate), the same field as `CourseOut` in [docs/openapi.json](../openapi.json).
- [core/kata_core/api/routes/course_progress.py](../../core/kata_core/api/routes/course_progress.py) router `/v1/courses` (gated by `require_feature("trainer")`): `GET /v1/courses/{course_id}/progress` (returns `ETag`), `PUT /v1/courses/{course_id}/progress` (needs `If-Match` revision), `PATCH /v1/courses/{course_id}/progress` (delta).
- [core/kata_core/api/routes/lesson_check.py](../../core/kata_core/api/routes/lesson_check.py) `POST /lesson-check` (`lesson_check_route`); request `LessonCheckIn`, response `LessonCheckOut`.
- [core/kata_core/lesson_check/checker.py](../../core/kata_core/lesson_check/checker.py) `ConceptCheck`, `check_lesson(conn, retriever, cfg, user_id, concept_ids)`, `_check_one` (the rule order below).
- [core/kata_core/api/routes/marks.py](../../core/kata_core/api/routes/marks.py) `GET /marks`, `PUT /marks/{topic_id}`, `DELETE /marks/{topic_id}`.
- [core/kata_core/api/routes/topics.py](../../core/kata_core/api/routes/topics.py) `GET /topics`, `POST /topics`, `POST /topics/{id}/aliases`.
- [core/kata_core/api/routes/named_lists.py](../../core/kata_core/api/routes/named_lists.py) router `/v1/lists`: `GET /v1/lists/{list_id}/items` (`get_list_items_route`) returns the visible concepts of the caller's list in label order, each with its topic label. Ownership check: `list_items(conn, user_id, list_id)` returns None for a list the caller does not own, and the route answers 404 then, so no other user's items leak.
- [core/kata_core/auth/service.py](../../core/kata_core/auth/service.py) `AuthContext`, `UserContext` (the request's resolved identity).
- [core/kata_core/auth/admin.py](../../core/kata_core/auth/admin.py) `build_parser`, `run`, `main`; CLI `python3 -m kata_core.auth.admin create-user NAME`.
- [core/kata_core/api/routes/usage.py](../../core/kata_core/api/routes/usage.py) `POST /usage` (`record_usage`, 204), `GET /usage` (`read_usage`, returns `UsageOut`); request model `UsageIn` .
- [core/kata_core/storage/usage.py](../../core/kata_core/storage/usage.py) `add_usage(conn, user_id, day, micro_usd)` - one atomic upsert, raises `ValueError` when negative; `get_usage(conn, user_id, day) -> (micro_usd, calls)`.
- [core/kata_core/api/routes/usage.py](../../core/kata_core/api/routes/usage.py) `GET /usage` returns the add-on's token usage as the `addon` list next to the server-key `micro_usd` and `calls`. Storage: `get_addon_usage` in [core/kata_core/storage/usage.py](../../core/kata_core/storage/usage.py).
- [core/migrations/0030_usage_addon.sql](../../core/migrations/0030_usage_addon.sql) table `usage_addon_daily` (per user, day and model: input, output and cache tokens, `calls`). Advisory only: it never feeds the server-key cap.
- Trainer and mastery: see "Trainer" below for the routes, job kinds, tables and mastery rules.
- [core/migrations/0004_usage.sql](../../core/migrations/0004_usage.sql) table `usage_daily` (PK `user_id, day`; `micro_usd` bigint CHECK `>= 0`; `calls` integer).
- [core/kata_core/importer/skill_list.py](../../core/kata_core/importer/skill_list.py) `parse(text)`, `import_list(conn, user_id, text)`, `ParseError`.
- [core/kata_core/jobs/queue.py](../../core/kata_core/jobs/queue.py) `enqueue(conn, user_id, payload, kind=...)`, `claim_next(..., kinds)` (lease), `complete` (returns bool), `store_output` (returns `Job | None`), `fail` (returns bool), `fail_exhausted`, `get_job`. `Job.kind` defaults to `tag` (`DEFAULT_KIND`).
- [core/kata_core/jobs/runner.py](../../core/kata_core/jobs/runner.py) `Registry` (`handlers`, `output_hooks`), `load_registry()` (imports every `kata_core.<pkg>.job_kinds`; a kind registered twice raises `ValueError`), `run_once(conn, registry, now, lease_seconds)` (claims one job with a handler; a handler error marks it failed), `run_output_hook`, `serve(...)`, `run_forever(cfg, registry)`.
- [core/kata_core/jobs/__main__.py](../../core/kata_core/jobs/__main__.py) `main` - entry for `python -m kata_core.jobs` (core-run job runner; `run_forever`).
- [core/kata_core/storage/provision.py](../../core/kata_core/storage/provision.py) `connect`, `create_database`, `drop_database`, `migrate`.
- [core/kata_core/storage/users.py](../../core/kata_core/storage/users.py) `create_user`.
- [core/kata_core/storage/marks.py](../../core/kata_core/storage/marks.py) `set_mark`, `is_known`.
- [core/kata_core/storage/concepts.py](../../core/kata_core/storage/concepts.py) `CONCEPT_STATES`, `MARK_SOURCES` (`user`, `trainer`), `create_concept`, `concept_visible`, `set_concept_mark(..., source=...)`, `concept_mark_source`, `list_concept_marks_detail`, `get_concept_mark_detail`, `clear_concept_mark`, `concept_label`.
- [core/kata_core/storage/taxonomy.py](../../core/kata_core/storage/taxonomy.py) `ensure_topic`, `add_alias`, `topic_visible`, `find_topic`.
- [core/kata_core/storage/concept_merges.py](../../core/kata_core/storage/concept_merges.py) `record_merge` (core/kata_core/storage/concept_merges.py:47), `undo_merge` (:85, idempotent; also rejects the pair), `canonical_of`, `active_merges_of`, `effective_state`, `is_rejected` - non-destructive per-user merges; no marks move, so undo restores all.
- [core/kata_core/scan/auto_merge.py](../../core/kata_core/scan/auto_merge.py) `maybe_merge` (core/kata_core/scan/auto_merge.py:40) - merges a scan-extract `same_as` hit into the named concept of the topic when confidence >= threshold; any failed check merges nothing.
- [core/migrations/0031_concept_merges.sql](../../core/migrations/0031_concept_merges.sql) tables `concept_merges` (active merge unique per `(user_id, merged_id)`) and `concept_merge_rejected` (`low_id < high_id`).
- [core/kata_core/api/routes/concepts.py](../../core/kata_core/api/routes/concepts.py) `POST /merges/{merge_id}/undo` (`undo_concept_merge_route`, core/kata_core/api/routes/concepts.py:121; 204, idempotent, 404 when not the caller's).
- [core/migrations/0001_init.sql](../../core/migrations/0001_init.sql) tables: `users`, `enrolment_codes`, `devices`, `categories`, `topics`, `topic_aliases`, `marks`, `jobs`.
- [core/migrations/0002_concepts.sql](../../core/migrations/0002_concepts.sql) tables: `concepts` (unique label index per topic and owner), `concept_marks` (PK `user_id, concept_id`; cascade on user delete).
- [core/migrations/0003_retrieval.sql](../../core/migrations/0003_retrieval.sql) table `retrieval_entries` (`owner_user_id` NULL = shared, `tsv` generated with `to_tsvector('simple', body)`, `embedding real[]` and `embedding_model`; GIN index, owner index).
- [core/kata_core/retrieval/embedder.py](../../core/kata_core/retrieval/embedder.py) `Embedder` (Protocol), `FakeEmbedder`, `_ModelEmbedder` (sentence_transformers, built only by `load_embedder`), `cosine`, `load_embedder(cfg)`; config read, (`dimensions`), (`model_name`).
- [core/kata_core/retrieval/fusion.py](../../core/kata_core/retrieval/fusion.py) `rrf(rankings, k)` - reciprocal rank fusion, an item at rank r scores `1 / (k + r)`.
- [core/kata_core/retrieval/store.py](../../core/kata_core/retrieval/store.py) `add_entry(...)` (stores body, embedding and `embedder.name`), `keyword_search(conn, user_id, query, limit)` (`websearch_to_tsquery('simple', ...)`).
- [core/kata_core/retrieval/retriever.py](../../core/kata_core/retrieval/retriever.py) `Hit`, `Retriever`, `from_config(conn, cfg)` (reads `[retrieval] rrf_k` and `candidate_limit`), `search(user_id, query, limit)`, `_vector_ranking` (cosine in Python over visible entries of the same `embedder.name`).
- [core/kata_core/api/routes/mcp.py](../../core/kata_core/api/routes/mcp.py) `POST /mcp` (`mcp_post`; 204 for a notification).
- [core/kata_core/mcp/rpc.py](../../core/kata_core/mcp/rpc.py) `handle(conn, cfg, user_id, message, at)` - answers one decoded message, None for a notification; `TOOLS` (`tools/list` payload); `PROTOCOL_VERSION`; error codes.
- [core/kata_core/mcp/tools.py](../../core/kata_core/mcp/tools.py) `kata_search(conn, cfg, user_id, query, limit, at)` (limit clamped 1..10); `kata_concept_state(conn, user_id, concept, at)`; `_finish` (gate, then journal).
- [core/kata_core/mcp/gate.py](../../core/kata_core/mcp/gate.py) `gate(text) -> GateResult(allowed, text, reason)`; `safe_concept_name`; `MAX_RESULT_BYTES` 4096.

- [core/kata_core/egress/scanner.py](../../core/kata_core/egress/scanner.py) `scan(text) -> list[Finding]` - secret rules; findings hold rule kind and offset only; `Finding`, `RULES`; the URL span is scheme plus host only (from `scheme://` to the first `/`, `?`, `#`, whitespace or delimiter); a `high_entropy` match lying wholly inside that span is not a finding, so a token in the path or query is scanned.
- [core/kata_core/api/routes/journal.py](../../core/kata_core/api/routes/journal.py) `GET /v1/journal` (`list_journal`; `limit` default 50, `before_id`); response `JournalPageOut`, items `JournalItemOut`.
- [core/kata_core/journal/store.py](../../core/kata_core/journal/store.py) `write_entry(conn, user_id, kind, detail, at) -> id`; `read_page(conn, user_id, limit, before_id)`; `JournalEntry`; `MIN_PAGE_LIMIT` 1, `MAX_PAGE_LIMIT` 200.
- [core/migrations/0005_journal.sql](../../core/migrations/0005_journal.sql) table `journal_entry` (`id` bigserial, `user_id` cascade, `kind`, `detail` jsonb, `created_at`); index on `(user_id, id DESC)`.
- [core/kata_core/policy/engine.py](../../core/kata_core/policy/engine.py) `Policy` - in-memory per-user decisions; `__init__(config, clock)`, `from_config(cfg, clock)`, `observe(user_id, event_kind, at) -> list[Decision]`. Event kinds `EventKind` (`error`, `ok`, `idle`); decision kinds `DecisionKind` (`quiet_mark`, `nudge`, `stop`).
- [core/kata_core/policy/engine.py](../../core/kata_core/policy/engine.py) `PolicyConfig` (frozen; fields from `[policy]`), `from_config`; `Decision` (`kind`, `user_id`, `at`, `detail`).
- [core/kata_core/api/routes/events.py](../../core/kata_core/api/routes/events.py) `POST /v1/events` (`post_events`; body `EventsIn`, at most `MAX_EVENTS_PER_BATCH` 100; response `EventsOut`); accepted events go to `Policy.observe` and decisions to `enqueue_decisions`.
- [core/kata_core/api/routes/events.py](../../core/kata_core/api/routes/events.py) `GET /v1/messages` (`get_messages`; response `MessagesOut`); each message is returned once.
- [core/kata_core/api/routes/events.py](../../core/kata_core/api/routes/events.py) `_policy(request)` - one `Policy` per app, cached on `app.state.policy`.
- [core/kata_core/events/envelope.py](../../core/kata_core/events/envelope.py) `validate(raw, now) -> Envelope | Rejection`; `Envelope` (`event_id`, `type`, `occurred_at`, `payload`); `Rejection(reason)`; reasons `bad_envelope`, `unknown_type`, `clock_skew`.
- [core/kata_core/events/store.py](../../core/kata_core/events/store.py) `ingest(conn, user_id, device_id, env, now)` - returns `accepted` or `duplicate`.
- [core/kata_core/delivery/messages.py](../../core/kata_core/delivery/messages.py) `enqueue(conn, user_id, kind, body, now)`; `deliver_pending(conn, user_id, now, limit=50)`; `enqueue_decisions(conn, decisions, now)`; `Message`.
- [core/kata_core/journal/store.py](../../core/kata_core/journal/store.py) `write_entry` is called by [core/kata_core/delivery/messages.py](../../core/kata_core/delivery/messages.py) (one `message_delivered` entry per delivered message).
- [core/migrations/0006_events.sql](../../core/migrations/0006_events.sql) tables `event` (UNIQUE `user_id, event_id`) and `message` (`delivered_at` NULL = pending); pending index .

## Key files
- [core/kata_core/egress/scanner.py](../../core/kata_core/egress/scanner.py) - secret scanner rules.
- `core/kata_core/api/` - FastAPI app, dependencies, route modules (`routes/`).
- `core/kata_core/auth/` - OIDC bearer check ([oidc.py](../../core/kata_core/auth/oidc.py), Pocket ID tokens only), admin CLI ([admin.py](../../core/kata_core/auth/admin.py), `create-user`). Device tokens and enrolment codes are removed.
- `core/kata_core/storage/` - repository layer (SQL lives here, not in routes).
- [core/kata_core/jobs/queue.py](../../core/kata_core/jobs/queue.py) - tagging queue with expiring leases.
- [core/kata_core/importer/skill_list.py](../../core/kata_core/importer/skill_list.py) - skill list parser and import.
- [core/kata_core/storage/provision.py](../../core/kata_core/storage/provision.py) - create/drop DB, apply migrations.
- [core/kata_core/api/routes/usage.py](../../core/kata_core/api/routes/usage.py) and [core/kata_core/storage/usage.py](../../core/kata_core/storage/usage.py) - per-user daily spend (micro-USD) and call count.
- [core/migrations/0004_usage.sql](../../core/migrations/0004_usage.sql) - `usage_daily`.
- [core/migrations/0005_journal.sql](../../core/migrations/0005_journal.sql) - `journal_entry`.
- [core/kata_core/journal/store.py](../../core/kata_core/journal/store.py) and [api/routes/journal.py](../../core/kata_core/api/routes/journal.py) - per-user journal, paged newest first.
- [core/kata_core/policy/engine.py](../../core/kata_core/policy/engine.py) - pure policy decisions (nudge, stop, quiet mark) from error and idle events; config `[policy]`.
- `core/kata_core/events/` - device event envelope validation ([envelope.py](../../core/kata_core/events/envelope.py)) and idempotent storage (`store.py`).
- [core/kata_core/delivery/messages.py](../../core/kata_core/delivery/messages.py) - message queue: enqueue, once-only delivery, policy decisions as messages.
- [core/migrations/0006_events.sql](../../core/migrations/0006_events.sql) - `event` and `message` tables.
- [core/migrations/0007_token_scope.sql](../../core/migrations/0007_token_scope.sql) - `devices.scope` (`api` default, or `mcp`); pre-existing tokens stay `api`.
- [core/migrations/0008_job_kind.sql](../../core/migrations/0008_job_kind.sql) - `jobs.kind` (default `tag`), `jobs.output` (jsonb) and `jobs_kind_status` index.
- [core/migrations/0009_trainer.sql](../../core/migrations/0009_trainer.sql) - `course` (status `queued`, `generating`, `building`, `ready`, `failed`), `course_file`, `course_artifact` (unused), `course_item_map`.
- [core/migrations/0010_mastery.sql](../../core/migrations/0010_mastery.sql) - `concept_marks.source` (`user` or `trainer`), `trainer_evidence`, `concept_mastery`; also creates `trainer_progress`, which no code reads or writes.
- [core/migrations/0011_progress_doc.sql](../../core/migrations/0011_progress_doc.sql) - `trainer_progress_doc` (`course_id` primary key, `user_id`, `revision`, `doc`).
- `core/kata_core/trainer/` and `core/kata_core/knowledge/` - course generation, progress saves, mastery rules (see "Trainer").
- The `dojo` CLI adapter (`TrainerCli`, `TrainerError`, `Diagnostic`, `DojoTrainerCli`) is removed with `course.build`. [core/kata_core/trainer/progress.py](../../core/kata_core/trainer/progress.py) - progress document store, `save_progress` and `save_delta`.
- [core/migrations/0012_syllabus.sql](../../core/migrations/0012_syllabus.sql) - `syllabus`, `syllabus_module`, `syllabus_module_concept`.
- [core/migrations/0013_tracks.sql](../../core/migrations/0013_tracks.sql) - `track`, `track_item`, `planning_budget`, `decision_point`.
- [core/migrations/0014_course_unique_title.sql](../../core/migrations/0014_course_unique_title.sql) - renames duplicate course titles per user (` (k)` suffix), then unique index `course_user_id_title_norm_uidx` on the normalised title. `NORMAL_TITLE_SQL` ([core/kata_core/trainer/store.py](../../core/kata_core/trainer/store.py)) must match the index text; [tests/core/test_course_title_unique.py](../../tests/core/test_course_title_unique.py) checks it.
- [core/migrations/0015_concept_model.sql](../../core/migrations/0015_concept_model.sql) - schema of the concept model: table `concept_aliases` (unique per topic, alias and owner, case-insensitive), `concepts.definition`, `concepts.added_at`, `concepts.last_viewed_at`, table `concept_ignored`. Schema only.
- [core/migrations/0016_topic_to_concept.sql](../../core/migrations/0016_topic_to_concept.sql) - data only: copies topic aliases and known topic marks to concepts (`concept_aliases`, `concept_marks`). Idempotent: every insert has an `ON CONFLICT` guard.
- [core/kata_core/storage/concept_aliases.py](../../core/kata_core/storage/concept_aliases.py) - `add_concept_alias`, `list_concept_aliases`, `resolve_concept` (case-insensitive; own match beats shared, label beats alias).
- [core/kata_core/storage/concept_rank.py](../../core/kata_core/storage/concept_rank.py) - `concept_relevance` (sum of `priority + 1` over the caller's active tracks covering the concept) and `block_state` (derived from concept marks; a topic never decides it).
- [core/kata_core/api/routes/concept_lists.py](../../core/kata_core/api/routes/concept_lists.py) - `GET /concepts/sorted`, `POST /concepts/block-state`, `POST /concepts/{id}/viewed`. Routes in [api/routes/concepts.py](../../core/kata_core/api/routes/concepts.py): aliases, definition, ignore and hard delete.
- `core/kata_core/planning/` - planning (see "Planning"): [syllabus_store.py](../../core/kata_core/planning/syllabus_store.py), [tracks_store.py](../../core/kata_core/planning/tracks_store.py) (every query filters by `user_id`), [triage.py](../../core/kata_core/planning/triage.py) and [allocate.py](../../core/kata_core/planning/allocate.py) (pure), `plan.py` (`build_plan`), [decisions.py](../../core/kata_core/planning/decisions.py) (`open_point`, `decide`), [syllabus_flow.py](../../core/kata_core/planning/syllabus_flow.py), `job_kinds.py`.
- [core/kata_core/lists/store.py](../../core/kata_core/lists/store.py) - named concept lists: create, rename, delete, add and remove concepts, add a topic; every call takes the acting user id. Routes in [api/routes/named_lists.py](../../core/kata_core/api/routes/named_lists.py).
- [core/kata_core/planning/goals_store.py](../../core/kata_core/planning/goals_store.py) - track goals, their sources and concept links; [planning/velocity.py](../../core/kata_core/planning/velocity.py) - progress, velocity and pace (pure, clock injected); routes in [api/routes/track_goals.py](../../core/kata_core/api/routes/track_goals.py).
- [core/kata_core/trainer/rungs.py](../../core/kata_core/trainer/rungs.py) - course start rung: pure mapping from concept state to dojo ladder stage.
- [core/kata_core/importer/syllabus.py](../../core/kata_core/importer/syllabus.py) - syllabus text to modules (`parse_modules`) and extracted-module check (`validate_extracted`); pure, no database.
- [core/migrations/0001_init.sql](../../core/migrations/0001_init.sql) - schema.
- [core/migrations/0002_concepts.sql](../../core/migrations/0002_concepts.sql) - concepts and concept marks.
- [core/migrations/0003_retrieval.sql](../../core/migrations/0003_retrieval.sql) - retrieval entries (full-text plus optional embedding).
- [core/kata_core/lesson_check/checker.py](../../core/kata_core/lesson_check/checker.py) - per-concept known/learning/abstain rule (`check_lesson`); route in [api/routes/lesson_check.py](../../core/kata_core/api/routes/lesson_check.py).
- `core/kata_core/mcp/` and [core/kata_core/api/routes/mcp.py](../../core/kata_core/api/routes/mcp.py) - MCP server: raw JSON-RPC 2.0 ([rpc.py](../../core/kata_core/mcp/rpc.py)), two read tools ([tools.py](../../core/kata_core/mcp/tools.py)), egress gate on every tool result ([gate.py](../../core/kata_core/mcp/gate.py)). Contract in [docs/api.md](../api.md) (MCP).
- `core/kata_core/retrieval/` - hybrid retrieval: [embedder.py](../../core/kata_core/retrieval/embedder.py) (embedder interface, fake and model embedders), [fusion.py](../../core/kata_core/retrieval/fusion.py) (RRF), `store.py` (entry writes and keyword search), [retriever.py](../../core/kata_core/retrieval/retriever.py) (keyword plus vector ranks fused).
- [core/migrations/0023_m23_jobs.sql](../../core/migrations/0023_m23_jobs.sql) - `page_summary` and `reader_document`.
- [core/migrations/0024_joke_cache.sql](../../core/migrations/0024_joke_cache.sql) - `joke_cache`.
- [core/migrations/0025_exam_mode.sql](../../core/migrations/0025_exam_mode.sql) - `exam_mode_session`, `exam_mode_signal`, `exam_mode_proposal_decision` (exam mode recorder core; see "Exam mode (recorder core)").
- `core/kata_core/summary/`, `core/kata_core/reader/` and `core/kata_core/jokes/` - page summary, reader document and joke jobs.
- No cloud check on the server: the job routes take no cloud token and answer no 409 for a missing one. Where a model call runs is set by the task class's chain in `[model_chains]`, not by the core.

## Invariants and gotchas
- Sign-in is OIDC only: the bearer is a Pocket ID access token checked by [core/kata_core/auth/oidc.py](../../core/kata_core/auth/oidc.py). Kata issues no token and stores no code; a machine token gets 403 outside `[oidc] machine_routes`.
- `users.oidc_sub` (migration [core/migrations/0026_oidc_publish.sql](../../core/migrations/0026_oidc_publish.sql)) holds the `sub` claim, unique per user. The learn topic-stats call sends it as the learner id; kata never invents a learner id.
- User id always comes from the bearer token, never from body or path.
- Job leases: `claim_next` sets `lease_expires_at = now + lease_seconds` (`[jobs] lease_seconds = 900`); expired leases are reclaimable. `complete`/`fail` return False for a job not leased by that user.
- Import is atomic: a bad line returns 422 with line number and changes nothing ([docs/api.md](../api.md)).
- Cross-user access returns "not found", not "forbidden" (`get_job`, `complete`).
- Private topics and aliases belong to their creator; shared topics are visible to all users.
- Concept marks are private: every `concept_marks` row carries `user_id`, and `GET /concepts/marks` returns only the caller's rows. A concept is visible when its topic is visible and it is shared or owned by the caller (`concept_visible`, [core/kata_core/storage/concepts.py](../../core/kata_core/storage/concepts.py)); a mark on a hidden concept gets 404 (`LookupError` in `set_concept_mark`).
- [pyproject.toml](../../pyproject.toml) comment says "stdlib only", but [pyproject.toml](../../pyproject.toml) lists fastapi, psycopg, httpx, uvicorn. Comment is stale (code fix outside docs/).
- Migration files match `MIGRATION_GLOB` (`[0-9][0-9][0-9][0-9]_*.sql`, [core/kata_core/storage/provision.py](../../core/kata_core/storage/provision.py)); applied state is tracked in `schema_migrations` ([core/kata_core/storage/provision.py](../../core/kata_core/storage/provision.py)).
- Retrieval entries are private per owner or shared (`owner_user_id` NULL). Both the keyword and the vector side filter on `owner_user_id IS NULL OR owner_user_id = <caller>`, so a private entry of one user never reaches another ([core/kata_core/retrieval/store.py](../../core/kata_core/retrieval/store.py), [core/kata_core/retrieval/retriever.py](../../core/kata_core/retrieval/retriever.py)).
- Vector ranking is cosine in Python over `real[]` embeddings, no pgvector yet; only entries whose `embedding_model` equals the active `embedder.name` are compared ([core/kata_core/retrieval/retriever.py](../../core/kata_core/retrieval/retriever.py)).
- Retrieval config (`[retrieval]`, [config/kata.example.toml](../../config/kata.example.toml)): `embedder` = `"fake"` or `"model"` (any other value raises ValueError, [core/kata_core/retrieval/embedder.py](../../core/kata_core/retrieval/embedder.py)); `dimensions` (fake embedder size); `rrf_k` (RRF constant, example value 60); `candidate_limit` (max ids taken per side); `model_name` (sentence_transformers model id, read at [core/kata_core/retrieval/embedder.py](../../core/kata_core/retrieval/embedder.py); the example file sets it at [config/kata.example.toml](../../config/kata.example.toml)).
- Tests use `FakeEmbedder` only. The `model` embedder is never run in CI.
- Lesson check rule order (`check_lesson`, [core/kata_core/lesson_check/checker.py](../../core/kata_core/lesson_check/checker.py)), per concept, in input order: (1) a concept not visible to the user raises `LookupError`, and the route answers 404 for the whole request; (2) a mark of the user wins and its state is taken as is (`source` `mark`); (3) otherwise the concept label is searched in the user's visible retrieval entries, and hits scoring at least `[lesson_check] min_score` are kept; (4) no kept hit gives `abstain`; (5) `known_hits` or more kept hits give `known`, fewer give `learning`. Retrieval never gives `new`.
- Score scale: hits carry the fused RRF score (`1 / (rrf_k + rank)` summed over the keyword and vector lists). With the example `rrf_k` 60, one list gives at most 1/61, below the example `min_score` 0.02, so a hit passes only when both lists rank it.
- Lesson check reads `[lesson_check]` (`min_score`, `known_hits`, `search_limit`) and `[retrieval]` (through `Retriever.from_config`); every query filters by `user_id`.
- Usage is per user per day in UTC: `usage_daily` is keyed by `(user_id, day)` and money is integer micro-USD; the route takes the day from the server clock ([core/kata_core/api/routes/usage.py](../../core/kata_core/api/routes/usage.py)), never from the client.
- `POST /usage` adds spend and counts one call in a single upsert ([core/kata_core/storage/usage.py](../../core/kata_core/storage/usage.py)); the worker makes no cap check; the relay's advisory usage is recorded for the owner's day in `usage_addon_daily` (same file).
- Journal reads page by id: `before_id` is the id of the last item of the previous page; pages never overlap or skip ([core/kata_core/journal/store.py](../../core/kata_core/journal/store.py)). `limit` is validated 1..200 by the route (422) and clamped again in the store.
- Journal `user_id` comes from the token ([core/kata_core/api/routes/journal.py](../../core/kata_core/api/routes/journal.py)); rows cascade on user delete ([core/migrations/0005_journal.sql](../../core/migrations/0005_journal.sql)).
- `write_entry` takes `at` from the caller; the store does not set `created_at` ([core/kata_core/journal/store.py](../../core/kata_core/journal/store.py)).
- `Policy` state lives in process memory only: restart forgets error windows, last-seen times and rate limits ([core/kata_core/policy/engine.py](../../core/kata_core/policy/engine.py)).
- Policy order: stop is checked first and, when it fires, only the stop is returned; a rate-limited stop has not fired, so the nudge may still fire ([core/kata_core/policy/engine.py](../../core/kata_core/policy/engine.py)).
- Policy events older than `late_event_seconds` before the clock are dropped with no state change ([core/kata_core/policy/engine.py](../../core/kata_core/policy/engine.py)).
- Policy rate limit is per user and per decision kind ([core/kata_core/policy/engine.py](../../core/kata_core/policy/engine.py)). A quiet mark needs prior activity; idle with no earlier `ok`/`error` gives nothing ([core/kata_core/policy/engine.py](../../core/kata_core/policy/engine.py)).
- Unknown event kind raises `ValueError` ([core/kata_core/policy/engine.py](../../core/kata_core/policy/engine.py)).
- Event ingest: a rejected event is never stored; a duplicate `event_id` (`ON CONFLICT DO NOTHING`, [core/kata_core/events/store.py](../../core/kata_core/events/store.py)) is not observed again; only `accepted` events reach `Policy.observe` ([core/kata_core/api/routes/events.py](../../core/kata_core/api/routes/events.py)).
- Event `user_id` and `device_id` come from the token ([core/kata_core/api/routes/events.py](../../core/kata_core/api/routes/events.py)); `event_id` is unique per user, not globally ([core/migrations/0006_events.sql](../../core/migrations/0006_events.sql)).
- Messages are delivered once: `deliver_pending` sets `delivered_at`; rows locked by a concurrent delivery are skipped ([core/kata_core/delivery/messages.py](../../core/kata_core/delivery/messages.py)).
- `POST /v1/events` returns the caller's pending messages in its response (piggyback); `GET /v1/messages` returns and marks them the same way ([core/kata_core/api/routes/events.py](../../core/kata_core/api/routes/events.py)).
- MCP gate order is fixed: size first (UTF-8 bytes, `surrogatepass`, [core/kata_core/mcp/gate.py](../../core/kata_core/mcp/gate.py)), then secret scan; no flag skips it ([core/kata_core/mcp/gate.py](../../core/kata_core/mcp/gate.py)).
- A blocked MCP result has empty text and a reason naming the rule only (`size` or `secret:<kind>`), never the matched text ([core/kata_core/mcp/gate.py](../../core/kata_core/mcp/gate.py)); it writes one `egress_block` journal entry ([core/kata_core/mcp/tools.py](../../core/kata_core/mcp/tools.py)) and the tool result is `isError: true`.
- Bad tool arguments raise `InvalidParams` -> `-32602` ([core/kata_core/mcp/rpc.py](../../core/kata_core/mcp/rpc.py)); unknown methods `-32601`; batches and malformed messages `-32600`. Tool errors from the gate are normal results, not JSON-RPC errors.
- MCP tools write the journal, so the caller commits the connection ([core/kata_core/mcp/tools.py](../../core/kata_core/mcp/tools.py)).

## Depends on / used by
- Depends on: `config` (Config), Postgres via psycopg, FastAPI.
- Trainer: `trainer/` and `knowledge/` use [jobs/queue.py](../../core/kata_core/jobs/queue.py) (`enqueue`, `complete`, `fail`), [jobs/runner.py](../../core/kata_core/jobs/runner.py) (`Handler`, `OutputHook`), [journal/store.py](../../core/kata_core/journal/store.py) (`write_entry`), [storage/concepts.py](../../core/kata_core/storage/concepts.py) (marks and visibility), and the external trainer command from `[trainer] command`.
- Events: `events/` and `delivery/` use `policy` (`Policy.observe`) and [journal/store.py](../../core/kata_core/journal/store.py) (`write_entry`); [api/routes/events.py](../../core/kata_core/api/routes/events.py) wires them.
- MCP depends on: [egress/scanner.py](../../core/kata_core/egress/scanner.py) (`scan`), [journal/store.py](../../core/kata_core/journal/store.py) (`write_entry`), [retrieval/retriever.py](../../core/kata_core/retrieval/retriever.py) (`Retriever`), [storage/concepts.py](../../core/kata_core/storage/concepts.py) (`list_concept_marks_detail`), [auth/service.py](../../core/kata_core/auth/service.py) (`authenticate`, scope `mcp`).
- Used by: `tests/core/` (API and repository tests), [scripts/db/kata_db.py](../../scripts/db/kata_db.py) (provisioning). Model worker client: TODO(verify), not found in repo.

## Trainer
Course generation, progress saves and the mastery they move. Packages: `core/kata_core/trainer/`, `core/kata_core/knowledge/`, the job runner [core/kata_core/jobs/runner.py](../../core/kata_core/jobs/runner.py). Feature flag `[trainer] enabled`. The planning sections of the config are described under "Planning".
Flow:
1. `POST /v1/courses` (`create_course_route`, [core/kata_core/api/routes/courses.py](../../core/kata_core/api/routes/courses.py)) picks concepts: the named ids, else gaps (non-`known` and score below `[knowledge] known_threshold`), ordered learning, new, score, id, capped by `[trainer] max_concepts` ([core/kata_core/trainer/gaps.py](../../core/kata_core/trainer/gaps.py) `select_gaps`). Course row (`queued`) and a `course.generate` job are written in one transaction. 422 when no gap or unknown id.
2. The worker's `course.generate` handler ([worker/kata_worker/handlers/course.py](../../worker/kata_worker/handlers/course.py)) posts `{"items": [{concept_id, prompt, answer}]}` to `POST /jobs/{id}/output`.
3. Output hook `generate_output_hook` ([core/kata_core/trainer/job_kinds.py](../../core/kata_core/trainer/job_kinds.py)) runs `check_drafts`: concept ids must be in the job's set, text non-empty, at most 2000 characters, no control characters. Good drafts become `course_file` rows (`drafts/NNNN.json`), and queues a `course.publish` job (`publish.KIND`, [core/kata_core/trainer/publish.py](../../core/kata_core/trainer/publish.py)). Bad drafts set status `failed` (`fail_course`, [core/kata_core/trainer/job_kinds.py](../../core/kata_core/trainer/job_kinds.py)).
4. `course.publish` handler ([core/kata_core/trainer/publish.py](../../core/kata_core/trainer/publish.py) `handle`) is the publish seam: no local build. The first run PUTs the course source to the learn platform (`[learn_api] source_path`, owner = the user's OIDC `sub`) and queues a poll; each poll reads the platform build (`build_path`, `course_path`) and mirrors `queued`, `building`, `ready` or `failed` to `publish_state`, with the error text on failure. A poll repeats every `[learn_api] poll_delay_seconds` until a final state, and the course becomes `failed` after `poll_max_attempts` polls. With `[learn_api] base_url` empty nothing is queued and the course stays `draft`. Client: [core/kata_core/learn/client.py](../../core/kata_core/learn/client.py).
   - Bundle: `{"files": {path: text}}` is sent as the PUT body, with `?owner=<sub>` in the query. `_check_caps` ([core/kata_core/trainer/publish.py](../../core/kata_core/trainer/publish.py)) refuses a bundle over `[learn_api] bundle_max_files`, `bundle_max_file_bytes` (per file) or `bundle_max_total_bytes` before any call; the job fails with that text, nothing is sent.
   - Error mapping (`LearnClient._reply`, [core/kata_core/learn/client.py](../../core/kata_core/learn/client.py)): 401 and 403 become `Misconfigured` (client credentials refused); 404 becomes `NotFound`; 400, 413 and 422 become `BundleRejected` with the platform's `error` code; any other 4xx or 5xx becomes `UpstreamError`; a transport failure becomes `NetworkError`. `course.publish` marks the course `failed` with `learn: <error>` for every `LearnError`.
   - Delete: `DELETE /v1/courses/{course_id}` (`delete_course_route`, [core/kata_core/api/routes/courses.py](../../core/kata_core/api/routes/courses.py)) deletes the local row first and answers 204; with `[learn_api]` on and a stored `learn_course_id` it then enqueues a `course.unpublish` job (`unpublish.KIND`, [core/kata_core/trainer/unpublish.py](../../core/kata_core/trainer/unpublish.py)) with payload `{"learn_id": ...}`. The handler ([core/kata_core/trainer/unpublish.py](../../core/kata_core/trainer/unpublish.py) `handle`) DELETEs the course upstream by its stored learn id; a learn error is only logged, so the job's failure never reaches the request. A NULL `learn_course_id` queues nothing.
5. Progress: `PUT /v1/courses/{id}/progress` ([core/kata_core/api/routes/course_progress.py](../../core/kata_core/api/routes/course_progress.py)) takes the full document; `PATCH` takes a delta (items replace by id, `save_delta` [core/kata_core/trainer/progress.py](../../core/kata_core/trainer/progress.py)); `PUT ?import=1` stores without evidence. The doc is the dojo-native shape (`items` of `{ok, bad, s}`, numeric `resetAt`, other keys verbatim); `_doc_problem` checks only `items`. The save is a compare-and-swap on `revision` ([core/kata_core/trainer/progress.py](../../core/kata_core/trainer/progress.py) `save_progress`): 428 without `If-Match`, 412 with the current document on mismatch (PATCH with no stored doc: revision 0, `doc` null), 413 above `[trainer] max_progress_bytes` (4194304), 409 unless the course is `ready`.
6. Evidence: each item whose `ok` or `bad` rose writes one `trainer_evidence` row (dedup by the new counters) and calls `apply_evidence_delta` ([core/kata_core/knowledge/store.py](../../core/kata_core/knowledge/store.py)). A falling counter writes nothing.
7. Mastery ([knowledge/mastery.py](../../core/kata_core/knowledge/mastery.py), pure): start from the stored score, or `[knowledge] base_*` for the concept's mark state (`base_score`); delta `trainer_step * (ok - bad)` clamped to `trainer_max_step` (`step_delta`); clamp to [0, 1]; state by `known_threshold` and `learning_threshold` (`state_for`).
8. Marks: the trainer writes the concept mark with source `trainer` when the concept has no mark or a trainer mark. A user mark that disagrees is kept until `[knowledge] assertion_hold` contrary trainer updates, then overwritten (`hold_overrides`). Every update journals `knowledge.trainer_update` (`TRAINER_UPDATE_KIND`, [core/kata_core/knowledge/store.py](../../core/kata_core/knowledge/store.py)).
9. Job runner: `python -m kata_core.jobs` ([core/kata_core/jobs/__main__.py](../../core/kata_core/jobs/__main__.py)) runs `run_forever` ([core/kata_core/jobs/runner.py](../../core/kata_core/jobs/runner.py)). `load_registry` imports every `kata_core.<pkg>.job_kinds` module; [trainer/job_kinds.py](../../core/kata_core/trainer/job_kinds.py) provides `HANDLERS` (`course.publish`, `course.unpublish`) and `OUTPUT_HOOKS` (`course.generate`). `run_once` leases one core-run job, runs it in a savepoint, and marks it done or failed. Poll `[jobs] runner_poll_seconds`: the runner sleeps that long only when a round finds no job or raises; after a handled job it polls again at once.

Invariants and gotchas (trainer):
- Course and progress routes are per user: `course.user_id` comes from the token; another user's course is 404.
- A progress save writes all evidence and the revision in one transaction; a `LookupError` (course not the user's) rolls it back.
- Evidence rows are unique per `(user, course, item, new counters)`: replaying the same document changes nothing.
- A concept marked by the user is never changed by evidence until the hold count is reached; `source` is what tells user and trainer marks apart ([core/kata_core/storage/concepts.py](../../core/kata_core/storage/concepts.py), migration `0010`).
- `[knowledge]` thresholds must satisfy `learning <= known` (`mastery.state_for` raises otherwise).
- Course limit and titles: the limit is checked under the user row lock (`lock_user`, [core/kata_core/trainer/store.py](../../core/kata_core/trainer/store.py)); a title is unique per user after normalisation, enforced by the index in migration `0014`. A deleted course frees its slot and title. `[trainer] max_courses_per_user` must be an integer >= 0 ([core/kata_core/config.py](../../core/kata_core/config.py)); 0 means unlimited (`MAX_COURSES_UNLIMITED`, [core/kata_core/config.py](../../core/kata_core/config.py); the check is in `queue_course`, [core/kata_core/api/routes/courses.py](../../core/kata_core/api/routes/courses.py)).
- `course.publish` and `course.unpublish` load config inside the handler (`load_config` in [core/kata_core/trainer/publish.py](../../core/kata_core/trainer/publish.py), `process_config` in [core/kata_core/trainer/unpublish.py](../../core/kata_core/trainer/unpublish.py)), so the runner process needs `KATA_CONFIG`.
- `course.unpublish` is a worker-only kind ([core/kata_core/api/routes/jobs.py](../../core/kata_core/api/routes/jobs.py) `WORKER_ONLY_KINDS`): `POST /jobs` refuses it with 403, only the core runner takes it.
- The trainer binary is a config-supplied command, not part of this repo: `[trainer] command` is the `dojo` CLI (text output; `validate --json` exits 0 or 1, the other subcommands must exit 0; the adapter module was removed with `course.build`); the default `/opt/trainer/dojo` is a placeholder path ([config/kata.example.toml](../../config/kata.example.toml)). `[model_vision]`, the provider `vision` key and `api_key_env` are read by the worker providers and documented in [config/kata.example.toml](../../config/kata.example.toml) (the `[model_vision]` block); core only loads them as config sections.

### Course artifact

- Core no longer stores or serves built course files: the signed open link, `GET /c/{token}/{path}` and the artifact functions of [core/kata_core/trainer/store.py](../../core/kata_core/trainer/store.py) are gone. The table `course_artifact` stays in the schema ([core/migrations/0009_trainer.sql](../../core/migrations/0009_trainer.sql)) but no code reads or writes it.

## Planning
Syllabi, triage, study tracks, the weekly budget and decision points. Packages: `core/kata_core/planning/`, [core/kata_core/importer/syllabus.py](../../core/kata_core/importer/syllabus.py); migrations [0012_syllabus.sql](../../core/migrations/0012_syllabus.sql) and [0013_tracks.sql](../../core/migrations/0013_tracks.sql) (`0011` is the trainer progress document).
Feature flags: `[syllabus] enabled` guards `/v1/syllabi`; `[planning] enabled` guards `/v1/plan`, `/v1/tracks` and `/v1/decision-points`. A disabled feature answers 404 `feature disabled: <name>` ([core/kata_core/api/deps.py](../../core/kata_core/api/deps.py) `require_feature`).
Routes: `POST /v1/syllabi`, `GET /v1/syllabi` (paged), `GET` and `DELETE /v1/syllabi/{id}` ([core/kata_core/api/routes/syllabi.py](../../core/kata_core/api/routes/syllabi.py)); `GET /v1/plan`, `GET` and `PUT /v1/plan/budget` ([routes/plan.py](../../core/kata_core/api/routes/plan.py)); `POST` and `GET /v1/tracks`, `GET`, `PATCH` and `DELETE /v1/tracks/{id}`, `POST /v1/tracks/{id}/decision-points`, `POST /v1/decision-points/{id}/decide` ([routes/tracks.py](../../core/kata_core/api/routes/tracks.py)).
Flow:
1. Import: `POST /v1/syllabi` ([core/kata_core/api/routes/syllabi.py](../../core/kata_core/api/routes/syllabi.py)) calls `import_syllabus` ([planning/syllabus_flow.py](../../core/kata_core/planning/syllabus_flow.py)). `parse_modules` ([importer/syllabus.py](../../core/kata_core/importer/syllabus.py)) splits the text on markdown headings, else numbered lines, else one module for the whole text; input above `[syllabus] max_bytes` is refused. Each module is linked to the user's visible concepts whose label occurs in it (`syllabus_module_concept`).
2. Extraction: when no structure is found and `[syllabus] model_extract` is on, a `syllabus.extract` job is queued in the same transaction ([core/kata_core/api/routes/syllabi.py](../../core/kata_core/api/routes/syllabi.py)) and the answer is 202. The worker's `syllabus.extract` handler ([worker/kata_worker/handlers/syllabus.py](../../worker/kata_worker/handlers/syllabus.py)) posts the modules; the core output hook ([planning/job_kinds.py](../../core/kata_core/planning/job_kinds.py)) keeps them only when each body is a substring of the source and each title is short enough (`validate_extracted`), else it falls back to one module for the whole text.
3. Triage ([planning/triage.py](../../core/kata_core/planning/triage.py), pure, no clock): per module, no matched concept gives `new`; every matched score at or above `[knowledge] known_threshold` gives `known`; any score at or above `learning_threshold` gives `partly_known`; otherwise `new`. Action: `known` gives `skip`; `partly_known` gives `skim` when the known share is at or above `[planning] skim_share`, else `practice`; `new` gives `learn`. Effort is the action's minutes (`[planning] minutes_skip`, `minutes_skim`, `minutes_practice`, `minutes_learn`) times the module's units (`ceil(words / words_per_unit)`, at least 1). `triage_view` writes nothing.
4. Tracks and budget: a track has an optional deadline, priority and ordered items (a module or a label). `planning_budget` holds the weekly minutes per user (`GET` and `PUT /v1/plan/budget`).
5. Allocation ([planning/allocate.py](../../core/kata_core/planning/allocate.py), pure, clock injected): capacity of a deadline is `floor(minutes_per_week * days / 7)`, where `days` is the whole days from today to the deadline, never below 0. Active tracks run in order (deadline, -priority, id); items run in position order. An item is allocated while the running total stays within the capacity of its track's deadline. The first item that does not fit, and every later item of that track, is deferred; other tracks are still tried.
6. Decision points: `POST /v1/tracks/{id}/decision-points` opens a point at a track position (`open_point`). An open point holds its track's items after that position ([core/kata_core/planning/plan.py](../../core/kata_core/planning/plan.py) `build_plan`, passed to `allocate` as `hold_after`). `POST /v1/decision-points/{id}/decide` ([core/kata_core/planning/decisions.py](../../core/kata_core/planning/decisions.py) `decide`) changes the track and writes the `plan.decision` journal entry in one transaction.
7. Plan: `GET /v1/plan` ([planning/plan.py](../../core/kata_core/planning/plan.py) `build_plan`) loads the user's tracks, budget and open points, then calls `allocate`. The clock is injected, so tests pass a fixed date.

Invariants and gotchas (planning):
- Every planning query filters by `user_id` from the token. Another user's syllabus, track, budget or point reads as not found (404) and writes as nothing ([core/kata_core/planning/syllabus_store.py](../../core/kata_core/planning/syllabus_store.py), [core/kata_core/planning/tracks_store.py](../../core/kata_core/planning/tracks_store.py)).
- Module and item rows are written only after the ownership check passes.
- `allocate` never plans more minutes than a track's deadline capacity allows, and never plans an item after an open decision point on its track (tests: [tests/core/test_allocate.py](../../tests/core/test_allocate.py), [tests/core/test_plan_service.py](../../tests/core/test_plan_service.py)).
- Triage and allocation are pure: no database, no wall clock. Only the route and the store touch I/O.

## Deep health and migrate

- `GET /v1/health/deep` ([core/kata_core/api/routes/health.py](../../core/kata_core/api/routes/health.py) `deep_health`, router prefix `/v1/health`): unauthenticated; `_run_checks` runs a DB probe and `_migrations_current`: every migration file on disk recorded as applied). 200 when all pass, 503 with the failed check names. Carries booleans and names only, never row content, config values or driver error text.
- `python -m kata_core.migrate` ([core/kata_core/migrate.py](../../core/kata_core/migrate.py) `main`, `run`; [core/kata_core/storage/provision.py](../../core/kata_core/storage/provision.py) `pending_migrations`): applies pending migrations; `--check` lists pending versions and exits 1 when any. Compose runs it as the `migrate` service (image `kata:local`) before the `core` service ([deploy/compose.yaml](../../deploy/compose.yaml)).
- Tests: [tests/core/test_api_health.py](../../tests/core/test_api_health.py), [tests/core/test_migrate_cli.py](../../tests/core/test_migrate_cli.py).
- Invariant: the health route takes no token by design ([tests/core/test_core_flow.py](../../tests/core/test_core_flow.py)); keep it free of anything beyond the boolean checks.

## Device tool (`core/kata_device/`)

### Purpose
Runs on the owner's machine inside a git checkout. The device package `kata_device` is stdlib only; the `kata` entry point is not built yet. The pre-commit hook scans the staged added lines with `kata_core.egress.scanner.scan` and blocks a commit on a finding; the message names the rule kind and `file:line` only. A pass writes the staged tree hash to a marker. The post-commit hook compares the committed tree with the marker and queues a `bypassed` record when they differ. Results go to a local queue file; nothing is sent to the core yet. `python -m kata_device hooks install` writes the two hook scripts, and only when no hook of its own and no `core.hooksPath` exist. Design: [docs/decisions.md](../decisions.md) (device package sections).

### Public surface
- [core/kata_device/cli.py](../../core/kata_device/cli.py) `REGISTRY` - command name to `"module:function"`: `precommit`, `postcommit`, `hooks`, `term` (`kata_term.cli:main`; module not in repo, `TODO(verify)`).
- [core/kata_device/cli.py](../../core/kata_device/cli.py) `main(argv, registry=REGISTRY) -> int` - dispatch; unknown or unavailable command prints usage and returns 2. `_load(target)` imports the module only when its command runs.
- [core/kata_device/__main__.py](../../core/kata_device/__main__.py) - `python -m kata_device <command>` calls `cli.main`.
- [core/kata_device/precommit.py](../../core/kata_device/precommit.py) `main(argv, repo=None, now=None) -> int` - scan the staged added lines; exit 1 on a finding (`kata: blocked: <kind> at <path>:<line>` on stderr), else write the marker and exit 0. Any unexpected error prints one warning and exits 0 with no marker.
- [core/kata_device/postcommit.py](../../core/kata_device/postcommit.py) `main(argv, repo=None, now=None) -> int` - skipped while a rebase, merge, revert or cherry-pick is in progress; queues `precommit` with `result: bypassed` when HEAD's tree differs from the marker; clears the marker after every other run (kept when skipped for an in-progress rebase, merge, revert or cherry-pick, and kept when an error stops the run before the clear); always exits 0.
- [core/kata_device/hooks.py](../../core/kata_device/hooks.py) `main(argv, repo=None) -> int` - `python -m kata_device hooks install` only. `_install(repo)` writes the hooks, or prints the command lines (`_print_lines`) when `core.hooksPath` is set (`_hooks_path_set`) or a foreign hook exists. `_command_line(hook)` and `_script(hook)` build the hook text; `_hooks_dir(repo)` asks git for the hooks path.
- [core/kata_device/queue.py](../../core/kata_device/queue.py) `enqueue(git_dir, kind, detail, at)` - append one JSON line `{"kind", "detail", "at"}` to `<git_dir>/kata/queue.jsonl`. `read_queue(git_dir) -> list[dict]` - every record in append order.
- [core/kata_device/gitutil.py](../../core/kata_device/gitutil.py) `git_dir(repo)`; `write_tree(repo)` - tree hash of the index; `head_tree(repo)` - tree hash of HEAD; `staged_added_lines(repo)` - returns a list of `(path, line_no, text)` for each added line in the staged diff.
- [core/kata_device/marker.py](../../core/kata_device/marker.py) `write_marker(git_dir, tree)`; `read_marker(git_dir) -> str | None`; `clear_marker(git_dir)` - file `<git_dir>/kata/marker`, one line.

### Key files
- [core/kata_device/cli.py](../../core/kata_device/cli.py) - command registry and dispatch.
- [core/kata_device/precommit.py](../../core/kata_device/precommit.py), [core/kata_device/postcommit.py](../../core/kata_device/postcommit.py) - the two hook entry points.
- [core/kata_device/gitutil.py](../../core/kata_device/gitutil.py) - all git calls (diff parsing with the quoted-path unescape).
- [core/kata_device/marker.py](../../core/kata_device/marker.py), [core/kata_device/queue.py](../../core/kata_device/queue.py) - state files under the git directory.
- [core/kata_device/hooks.py](../../core/kata_device/hooks.py) - installer and the hook script text.

### Invariants and gotchas
- The hook never prints matched text or the line; only the rule kind and `file:line`. Queue records hold kinds and counts only.
- A hook error never blocks a commit: pre-commit fails open with a warning, post-commit always exits 0.
- A queue write failure does not let a blocked commit pass (`contextlib.suppress` around `enqueue` in [core/kata_device/precommit.py](../../core/kata_device/precommit.py)).
- The installer never overwrites a hook without its marker line (`# installed by kata hooks install`, [core/kata_device/hooks.py](../../core/kata_device/hooks.py)) or a `core.hooksPath`.
- The hook runs `sys.executable -m kata_device` with the `core` directory on `PYTHONPATH` ([core/kata_device/hooks.py](../../core/kata_device/hooks.py)); a moved checkout needs `python -m kata_device hooks install` again.

### Depends on / used by
- Depends on `kata_core.egress.scanner` ([core/kata_core/egress/scanner.py](../../core/kata_core/egress/scanner.py) `scan`; the one rule set, shared with the worker and the MCP gate). Stdlib otherwise.
- Used by git (the hooks) and, once built, by the `kata` entry point. No caller in `worker/` or `core/kata_core/`.
- Tests: `tests/device/` (one file per command module; gitutil and marker are covered through the hook tests).

## Terminal tool (`core/kata_term/`)

### Purpose
`kata term` runs the owner's shell inside a PTY, records each typed command line (masked) and the error kinds seen in the output, and sends them as `terminal.command` and `terminal.error` events to `POST /v1/events`. It runs only when the owner starts it. SSH capture is not proven ([docs/decisions.md](../decisions.md)).

### Public surface
Env names: `KATA_URL` (core base URL), `KATA_USER_SUB` (owner subject; the bearer comes from the `[term]` client-credentials keys in the `KATA_CONFIG` file, not from the environment), `KATA_TERM_MASKS` (path of the private mask list; default `~/.config/kata/term-masks`). Also read: `KATA_TERM_ACTIVE` (set in the child shell), `SHELL`, `XDG_STATE_HOME`.
- [core/kata_term/cli.py](../../core/kata_term/cli.py) `main` - entry point; [core/kata_term/cli.py](../../core/kata_term/cli.py) `default_spool_path` gives `<state>/kata/term-spool.jsonl`.
- [core/kata_term/session.py](../../core/kata_term/session.py) `run_session` - PTY relay; line buffer feeds `on_command`, an output scan feeds `on_error` with a kind.
- [core/kata_term/mask.py](../../core/kata_term/mask.py) `load_masks`, [core/kata_term/mask.py](../../core/kata_term/mask.py) `mask_command`, [core/kata_term/mask.py](../../core/kata_term/mask.py) `default_mask_path`, [core/kata_term/mask.py](../../core/kata_term/mask.py) `BUILTIN_PATTERNS`, [core/kata_term/mask.py](../../core/kata_term/mask.py) `MASK_TOKEN`.
- [core/kata_term/spool.py](../../core/kata_term/spool.py) `append`, [core/kata_term/spool.py](../../core/kata_term/spool.py) `read_all`, [core/kata_term/spool.py](../../core/kata_term/spool.py) `rewrite_without` - JSONL spool.
- [core/kata_term/client.py](../../core/kata_term/client.py) `ClientError`, [core/kata_term/client.py](../../core/kata_term/client.py) `build_event`, [core/kata_term/client.py](../../core/kata_term/client.py) `post_batch` - stdlib `urllib` batch post.

### Key files
- [core/kata_term/cli.py](../../core/kata_term/cli.py) - wiring: mask, spool, flush after each command and at exit, print `nudge` and `stop` messages.
- [core/kata_term/session.py](../../core/kata_term/session.py) - PTY child and line capture.
- [core/kata_term/mask.py](../../core/kata_term/mask.py), [spool.py](../../core/kata_term/spool.py), `client.py` - one concern each.

### Invariants and gotchas
- The error signal is a kind only; no output text is stored or sent.
- Closed set: [core/kata_term/session.py](../../core/kata_term/session.py) `ERROR_KINDS` (built from `ERROR_PATTERNS`) is the full set of kinds `on_error` may receive: `not_found`, `traceback`, `permission`, `error`. Adding a kind means changing `ERROR_PATTERNS` and this list together; [tests/term/test_term_session.py](../../tests/term/test_term_session.py) asserts every reported kind is in `ERROR_KINDS`, and `test_every_error_kind_has_a_case` asserts every kind has a test case.
- Masking runs before the spool write. The mask list and load errors are never logged or printed.
- Delivery is at-least-once: [core/kata_term/cli.py](../../core/kata_term/cli.py) `_flush` drops an event from the spool only after its batch post returns; the server dedupes by `event_id`, so a retry is safe.
- A failed post keeps events spooled; the session continues silently.

### Depends on / used by
- Stdlib only (no `kata_core` import). Talks to `POST /v1/events`.
- Tests: `tests/term/`.

## Relay

Purpose: the queue for model calls that a client's add-on answers. The worker queues a request, the add-on leases it and posts the answer; core never calls a client.

- [core/kata_core/relay/service.py](../../core/kata_core/relay/service.py): queues a call as a jobs row of kind `relay.chat` (the local engine) or `relay.cloud` (the add-on's cloud engine) owned by the user, enforces `max_request_bytes` and `max_answer_bytes`, and stores the answer or a failure reason code on the job. Reuses the jobs claim, lease and complete paths with lease pinning. `RELAY_TARGET_KINDS` maps each contract v2 engine target to its queue kind (`local` -> `relay.chat`, `cloud` -> `relay.cloud`); it is the single source for both. `post_neutral_result` stores a contract v2 result and, when it carries `usage`, records that usage for the owner's day (UTC) via `add_addon_usage` in the same transaction, so a refused post records nothing. `FailureReason` adds `no_engine` and `secret_blocked`.
- [core/kata_core/relay/contract.py](../../core/kata_core/relay/contract.py): the contract v2 neutral models. `NeutralRequest` is `{v: 2, target: "local" | "cloud", task_class, system, user, images, temperature, max_tokens}` and names no model, provider or URL; extra keys are forbidden, so a `model` or `url` key is refused. `NeutralResult` is `{v: 2, engine, text, usage}` with `usage` (`input_tokens`, `output_tokens`, `model`) advisory only. `Target = "local" | "cloud"`.
- [core/kata_core/api/routes/relay.py](../../core/kata_core/api/routes/relay.py): the routes. Worker routes take only the machine token; add-on routes take only the user token. `POST /relay/calls` takes the old form (`request` text plus optional `kind`) or contract v2 (`target` plus a `NeutralRequest` for it; `kind` must agree). `GET /relay/next` leases only by `?target=` with `format=2`; a poll without `format=2` gets 400. `POST /relay/{id}/result` takes `result` (a `NeutralResult`); a body with the removed raw `answer` string gets 400. See [api](../api.md).
- [core/kata_core/jobs/failure.py](../../core/kata_core/jobs/failure.py): the fixed failure reason codes, now including `no_engine` and `secret_blocked`. A code never carries a host or URL.

- Presence: `GET /relay/presence` reports whether the user's add-on polled `/relay/next` for the asked `kind` within `relay.presence_window_seconds`; the two kinds are tracked apart. Poll times live in process memory, so a core restart reads false until the next poll. Presence lives in core process memory in core/kata_core/relay/service.py. It is right only with one core process. With several workers a false negative sends the call to the cloud, which is the safe fallback.
- Model table and fallback: core names no model. The route on lease (`_route_for`) carries the task class's tiers with their deadlines, with local tiers dropped when `local_enabled` is off; the answer's `attempts` are stored with a failure, and the cost guard's per-tier totals feed deep health `cloud_usage`. A relay caller waits `relay.timeout_seconds` (210 in [config/kata.example.toml](../../config/kata.example.toml)) before the cloud fallback starts.
- Guard report and failure Details: `POST /relay/{job_id}/fail` stores the fixed `reason`, and optionally `rule` and `found_in` (the `FailRequest` body, [core/kata_core/api/routes/relay.py](../../core/kata_core/api/routes/relay.py)). The stored values come from fixed vocabularies and never carry matched text.
- No breaker: the worker has none. The presence check above finds an offline add-on, and the call fails at once with `relay_offline`.

Invariants: `relay.chat` and `relay.cloud` are never claimed by `GET /jobs/next` and never enqueued by `POST /jobs`; `/relay/next` alone leases them. An answer or failure lands only on the lease the add-on holds (`lease_expires_at`). Config keys are in [configuration](../configuration.md) under `[relay]`.

## Modelhost

`core/kata_core/modelhost/` holds the job kinds that control the GPU-PC model host: `modelhost.up`, `modelhost.use`, `modelhost.measure`, `modelhost.status`. The core validates and stores them; it runs none of them. The GPU-PC worker runs `modelctl` (see [worker](worker.md)).

- [core/kata_core/modelhost/spec.py](../../core/kata_core/modelhost/spec.py) `ENGINES` (`ollama`, `strata`, `none`); `MAX_TEXT`; `validate_payload(kind, payload)` - `modelhost.use` needs exactly `{"engine": <ENGINES>}`, the other three need `{}`; anything else raises `ValueError`.
- [core/kata_core/api/routes/jobs.py](../../core/kata_core/api/routes/jobs.py) - `POST /jobs` calls `validate_payload` for a `modelhost.*` kind and answers 422 with nothing queued (see [api](../api.md)).
- [core/kata_core/modelhost/job_kinds.py](../../core/kata_core/modelhost/job_kinds.py) `check_output(output)` - output must be `{ok: bool, text: str, capabilities?: object}`, `text` at most `MAX_TEXT` characters; otherwise `ValueError` and the job is not done.
- [core/kata_core/modelhost/job_kinds.py](../../core/kata_core/modelhost/job_kinds.py) `OUTPUT_HOOKS` - one hook per kind, found by `load_registry` ([core/kata_core/jobs/runner.py](../../core/kata_core/jobs/runner.py)). The package has no `HANDLERS`, so the core runner never claims these kinds.
- [core/kata_core/api/routes/jobs.py](../../core/kata_core/api/routes/jobs.py) - `GET /jobs/{job_id}` returns the stored `output` (null until the worker posts it).

Invariants:
- Jobs are per user: a worker token claims only its own user's jobs (`/jobs/next`).
- The core never works out what fits. Fit comes from the worker's measured capabilities document (schema 2), see [worker](worker.md).
- Tests: [tests/core/test_api_modelhost_jobs.py](../../tests/core/test_api_modelhost_jobs.py).

### Depends on / used by
- Depends on: `kata_core.jobs.runner` (`OutputHook`, `load_registry`), `kata_core.jobs.queue` (`Job`).
- Used by: [core/kata_core/api/routes/jobs.py](../../core/kata_core/api/routes/jobs.py) (422 on a bad payload); the worker's `kata_worker.modelhost` and handlers; the extension client ([extension/src/coreClient.ts](../../extension/src/coreClient.ts)); its `deleteConcept` calls `DELETE /concepts/{id}` (the block menu Delete); the list picker calls `GET /v1/lists` (`listNamedLists`) and `POST /v1/lists/{id}/concepts` (`addConceptsToList`) in the same client.

## Page scan

`core/kata_core/scan/` is the server side of the page scan: the extension reads a page, the worker classifies it and extracts its concepts, and the core matches the result to the owner's taxonomy and concepts. The owner's words always resolve inside one category (area): a same-named concept in another topic of the area is reused before a new concept is created.

- [core/kata_core/scan/job_kinds.py](../../core/kata_core/scan/job_kinds.py) `SCAN_CLASSIFY_KIND` = `scan.classify`, `SCAN_EXTRACT_KIND` = `scan.extract`; `OUTPUT_HOOKS` maps each kind to its hook, found by `load_registry` ([core/kata_core/jobs/runner.py](../../core/kata_core/jobs/runner.py)). The `tag` kind is unchanged and still served.
- [core/kata_core/scan/classify.py](../../core/kata_core/scan/classify.py) `classify_output_hook` - matches the worker's `{area, topic, candidates}` to a visible topic (case-insensitive, `match_taxonomy`); a miss creates the area and a private topic and marks the result `isNew`. It caches the classification per page and rewrites the output to `{areaId, topicId, area, topic, isNew, candidates}`. `candidates` are capped by `[scan] max_candidates`.
- [core/kata_core/scan/extract.py](../../core/kata_core/scan/extract.py) `extract_output_hook` - reads the payload `{area_id, topic_id, blocks: [{id, text}]}` (`_extract_payload`), refuses more than `[scan] max_blocks_per_job` blocks, skips each block the teachable check rejects, resolves the other concepts with `resolve_item`, drops concepts the owner ignores, and stores the rewritten blocks as the job output. A concept that needs the owner's choice keeps `conceptId` null and lists its candidates.
- [core/kata_core/scan/resolve.py](../../core/kata_core/scan/resolve.py) `resolve_item` - order: a remembered choice wins (`get_choice`); two or more candidate names (`MIN_CANDIDATES`) ask the owner; otherwise the word or name is looked up in the topic; with no hit, a same-normalised-name concept in another topic of the same category is reused; only then a private concept is created. `is_ignored` tells the hook whether to drop a concept.
- [core/kata_core/scan/teachable.py](../../core/kata_core/scan/teachable.py) `teachable(text, min_chars)` - pure check; rejects text shorter than `[scan] min_block_chars`, contact details, cookie notices, navigation lists (`_is_nav_list`), footers, legal text and boilerplate.
- [core/kata_core/scan/reassign.py](../../core/kata_core/scan/reassign.py) `reassign_word` - moves the owner's word from one concept to another of the same topic: removes the owner's private alias on the old concept, adds it to the new one (unless it is that concept's label) and remembers the choice. Marks are never touched. `LookupError` when a concept is not visible (404), `ValueError` when a concept is not in the topic (422).
- [core/kata_core/scan/overview.py](../../core/kata_core/scan/overview.py) `topic_overview` - read only; the concepts of a visible topic with the owner's mark state (unmarked counts as `new`; `STATES`), ordered by label, plus counts per state. Ignored concepts are left out.
- [tests/core/scan_evaluation.py](../../tests/core/scan_evaluation.py) `load_fixture`, `resolve_reply`, `score` - test-only helpers that score the classifier against a fixture of recorded replies, using the same resolution as the hook.
- [core/kata_core/storage/page_scan.py](../../core/kata_core/storage/page_scan.py) - `get_classification`, `put_classification`, `remember_choice`, `get_choice`.
- [core/migrations/0018_page_scan.sql](../../core/migrations/0018_page_scan.sql) - `page_classifications` (PK `user_id, page_key`; `topic_id`; `candidates` jsonb; cascade on user and topic delete) and `concept_choices` (PK `user_id, topic_id, word_key`; `concept_id`; cascade on user, topic and concept delete).

Routes (all bearer, user id from `current_user`, never from the body or query; full table in [docs/api.md](../api.md)):
- [core/kata_core/api/routes/scan_pages.py](../../core/kata_core/api/routes/scan_pages.py) `GET /scan/classification` (`get_page_classification`; 404 when the owner has none or the topic is no longer visible; candidates with no visible topic are dropped).
- [core/kata_core/api/routes/scan_pages.py](../../core/kata_core/api/routes/scan_pages.py) `POST /scan/choice` (`post_choice`; 204; 404 topic or concept not visible, 422 concept not in the topic).
- [core/kata_core/api/routes/scan_reassign.py](../../core/kata_core/api/routes/scan_reassign.py) `POST /scan/reassign` (`reassign_route`; 204; 404 not found, 422 concept not in the topic).
- [core/kata_core/api/routes/scan_overview.py](../../core/kata_core/api/routes/scan_overview.py) `GET /scan/overview` (`get_scan_overview`; 404 when the topic is not visible).

Invariants:
- A word is only ever resolved inside its own category (area), never outside it.
- Classification and choices are per owner: each row carries the owner's `user_id`.
- The hook raises `LookupError` when the job is not leased by the caller (same as the other output hooks).
- Tests: `tests/core/test_scan_*.py`, `tests/core/test_api_scan_*.py`, [tests/core/test_page_scan_store.py](../../tests/core/test_page_scan_store.py).

### Depends on / used by
- Depends on: `kata_core.jobs.runner` (`OutputHook`, `load_registry`), `kata_core.jobs.queue` (`Job`, `store_output`), `kata_core.storage.taxonomy`, `kata_core.storage.concepts`, `kata_core.storage.concept_aliases`.
- Chunked classify: a `scan.classify` payload with `chunks` is answered by heads only; the classify job output keeps the model's `picks` of teaching chunks (the stored classification does not), and the extension sends only those chunks' blocks to `scan.extract`.
- Per-block memory: `scan.extract` payloads with `page_key` and `block_hash` replace the block's concept set on each scan (`remember_block_concepts`, table `scan_block_concepts`, migration 0029); without them the block keeps no memory.
- Used by: the worker's `scan.classify` and `scan.extract` handlers ([worker](worker.md)); the extension scan and rescan ([extension](extension.md)); the routes above.

## Learn

Named lists, track goals and course regenerate and start rung. Migrations [0019_concept_lists.sql](../../core/migrations/0019_concept_lists.sql), [0020_track_goals.sql](../../core/migrations/0020_track_goals.sql) and [0021_course_version.sql](../../core/migrations/0021_course_version.sql).

- Lists: [core/kata_core/lists/store.py](../../core/kata_core/lists/store.py) owns `concept_list` and `concept_list_item` (one list per name and user, name normalised). Routes in [api/routes/named_lists.py](../../core/kata_core/api/routes/named_lists.py) under `/v1/lists`; the list-to-course route queues the same `course.generate` job as `POST /v1/courses`. Deleting a list keeps the courses made from it.
- Track goals: [core/kata_core/planning/goals_store.py](../../core/kata_core/planning/goals_store.py) (goals, sources, concept links; every query filters by the track's `user_id`). [planning/velocity.py](../../core/kata_core/planning/velocity.py) is pure: progress is known over total, velocity is concepts gained per day over `planning.velocity_window_days`, and pace is `slow`, `ok`, `fast` or `no_deadline`. Routes in [api/routes/track_goals.py](../../core/kata_core/api/routes/track_goals.py) under `/v1/tracks/{id}/goals`.
- Batch goals read: `GET /v1/tracks/goals?track_ids=1,2,3` ([api/routes/track_goals_batch.py](../../core/kata_core/api/routes/track_goals_batch.py)) answers `{"goals": {"<track_id>": [...]}}` for many tracks in one request. The query key is `track_ids`: comma-separated positive integers, distinct, at most 50 (`MAX_TRACK_IDS`); a non-integer id, an id out of range or more than 50 ids is 422. A track that is missing or belongs to another user is omitted from the answer, never 404.
- Regenerate: [api/routes/courses.py](../../core/kata_core/api/routes/courses.py) `regenerate_course` replaces the course row in place (same id, `version` plus one) and queues `course.generate` again for the carried and added concepts, passing each one's state and label to the job (`regenerate_course`, [core/kata_core/api/routes/courses.py](../../core/kata_core/api/routes/courses.py)). `CourseOut.version` (1 on create) is filled from the stored course version. The preview (`regenerate_preview_route`, [core/kata_core/api/routes/courses.py](../../core/kata_core/api/routes/courses.py)) lists carried, added and dropped concepts and writes nothing.
- Start rung: [core/kata_core/trainer/rungs.py](../../core/kata_core/trainer/rungs.py) maps new to stage 0, learning to the course `learning_rung` (0 to 3, default `trainer.learning_start_rung`), and known to no rung. Stage 4 is learned and is never a start rung. The job payload carries each concept's `start_rung`.

Invariants and gotchas:
- A list, goal or course that belongs to another user reads as not found (404); writes check ownership before they touch a row.
- A list adds only concepts visible to the caller; a private concept of another user is refused (422) and nothing is added.
- Regenerate is refused with 409 `course_busy` while the course is queued, generating or building.
- Reading PDF pages with images is not built A goal source stores its body as text; no PDF is read.
- Tests: [tests/core/test_lists_store.py](../../tests/core/test_lists_store.py), [tests/core/test_api_named_lists.py](../../tests/core/test_api_named_lists.py), [tests/core/test_api_list_course.py](../../tests/core/test_api_list_course.py), [tests/core/test_api_concept_lists.py](../../tests/core/test_api_concept_lists.py), [tests/core/test_goals_store.py](../../tests/core/test_goals_store.py), [tests/core/test_api_track_goals.py](../../tests/core/test_api_track_goals.py), [tests/core/test_velocity.py](../../tests/core/test_velocity.py), [tests/core/test_rungs.py](../../tests/core/test_rungs.py), [tests/core/test_api_course_regenerate.py](../../tests/core/test_api_course_regenerate.py).

## Learn status mapping

The learn platform sends counts only per topic group: `items.total`, `items.unseen`, `items.learning`, `items.mature`. Kata owns the status rule ([core/kata_core/learn/status_map.py](../../core/kata_core/learn/status_map.py), `map_group`), applied in `_groups` ([core/kata_core/api/routes/learn.py](../../core/kata_core/api/routes/learn.py)):

- `new`: total is 0, or every item is unseen.
- `known`: every item is mature.
- `learning`: anything else.

The learn platform never sends `new`, `learning` or `known`. Route: `GET /v1/learn/courses/{course}/topic-stats` ([docs/api.md](../api.md)).

## Summary and reader

Page summary cache and reader document jobs. Migration [core/migrations/0023_m23_jobs.sql](../../core/migrations/0023_m23_jobs.sql) (additive only) creates two tables: `page_summary` (one summary per `(url, text_sha256)`, shared by all users) and `reader_document` (one uploaded document per row, owned by `user_id`; `content` is the raw bytes, nulled once the job is done; `status` `queued`, `done` or `failed`; `text`, `page_count`, `error`).

- [core/kata_core/summary/service.py](../../core/kata_core/summary/service.py) `summary_payload(url, text_hash, text)` - builds the `page.summary` payload; `build_prompt` puts the page text between fixed markers and raises ValueError when the text holds a marker (route 422). `sanitise_summary` drops control characters, collapses whitespace and cuts to `[summary] max_summary_chars`. `store_summary` checks the worker reply and caches it.
- [core/kata_core/summary/job_kinds.py](../../core/kata_core/summary/job_kinds.py) `PAGE_SUMMARY_KIND` = `page.summary`; `summary_output_hook` calls `store_summary`; registered in `OUTPUT_HOOKS`.
- [core/kata_core/reader/service.py](../../core/kata_core/reader/service.py) `magic_matches(media_type, data)` - the upload bytes must match the declared type; `pages_text` checks the reply pages against `[reader] max_pages` and `max_text_chars_per_page`; `store_result` stores the text, or the failure code, and sets the row status; a bad reply stores only the failed status and raises ValueError so the job fails (`_reject`).
- [core/kata_core/reader/job_kinds.py](../../core/kata_core/reader/job_kinds.py) `READER_EXTRACT_KIND` = `reader.extract`; `extract_output_hook` loads `[reader]` and calls `store_result`; registered in `OUTPUT_HOOKS`. The job payload is `{"document_id": n}` only.
- [core/kata_core/storage/page_summary.py](../../core/kata_core/storage/page_summary.py) - `get_summary(conn, url, text_sha256)`, `put_summary`.
- [core/kata_core/storage/reader_documents.py](../../core/kata_core/storage/reader_documents.py) - `insert_document`, `get_document` (filters by `user_id`), `get_file` (filters by `user_id`), `set_done`, `set_failed`.
- Routes: [core/kata_core/api/routes/summary.py](../../core/kata_core/api/routes/summary.py) (`POST /summary`, `GET /summary`) and [core/kata_core/api/routes/reader.py](../../core/kata_core/api/routes/reader.py) (`POST /reader/documents`, `GET /reader/documents/{id}`, `GET /reader/documents/{id}/file`); both are picked up by `include_routers`. Contracts in [api](../api.md).

Invariants and gotchas:
- A summary is cached per `(url, text_sha256)`; a changed page text is summarised again. The page text is hashed, never logged.
- The reader upload is refused before anything is stored: `409 reader_disabled` while off, then 415, 413, 400 magic bytes.
- A document that belongs to another user reads as not found (404), for the status route and the file route alike.
- Core stores text only: the reader's page images are used by the worker and never reach core.
- The worker's reply is untrusted: shape and caps are checked, and control characters are removed before storage.
- Tests: [tests/core/test_api_summary.py](../../tests/core/test_api_summary.py), [tests/core/test_summary_service.py](../../tests/core/test_summary_service.py), [tests/core/test_api_reader.py](../../tests/core/test_api_reader.py), [tests/core/test_reader_service.py](../../tests/core/test_reader_service.py); worker side in [tests/worker/test_handler_summary.py](../../tests/worker/test_handler_summary.py) and [tests/worker/test_handler_reader_extract.py](../../tests/worker/test_handler_reader_extract.py).

## Source reads

A track's pasted source becomes area, topic and concept rows. The contract is in [docs/source-read.md](../source-read.md).

- [core/kata_core/api/routes/track_source_reads.py](../../core/kata_core/api/routes/track_source_reads.py) `create_source_read_route` - `POST /v1/tracks/{track_id}/source-reads`; checks the track (404), the size cap `SOURCE_READ_MAX_CHARS` (413) and the blank body (422), then queues the job in one transaction. Needs the `planning` feature.
- [core/kata_core/planning/job_kinds.py](../../core/kata_core/planning/job_kinds.py) `SOURCE_READ_KIND` = `track.source_read`; `OUTPUT_HOOKS` maps it to `source_read_output_hook`.
- [core/kata_core/planning/source_read.py](../../core/kata_core/planning/source_read.py) `source_read_output_hook` - reads the worker's `concepts` list, keeps the valid `area`, `topic` and `name` entries (`SOURCE_READ_NAME_MAX`, at most `SOURCE_READ_MAX_CONCEPTS` read, the rest counted as dropped), matches the visible taxonomy ignoring case, creates a private topic on a miss, resolves each concept and rewrites the output to `{"rows", "dropped"}`.

Invariants:
- Worker-only: `WORKER_ONLY_KINDS` in [core/kata_core/api/routes/jobs.py](../../core/kata_core/api/routes/jobs.py) holds `SOURCE_READ_KIND`, so the generic `create_job` route answers 403. A client cannot skip the size cap or the track check.
- The user id comes from `current_user`; a track of another user reads as 404.
- The hook raises `LookupError` when the job is not leased by the caller (same as the other output hooks).
- Nothing joins the track in this step; the rows wait for the user's confirm.
- Tests: [tests/core/test_api_track_source_reads.py](../../tests/core/test_api_track_source_reads.py), [tests/core/test_source_read_hook.py](../../tests/core/test_source_read_hook.py).

## Jokes

Joke fetch as a core-only job. Migration [core/migrations/0024_joke_cache.sql](../../core/migrations/0024_joke_cache.sql) adds the `joke_cache` table; [storage/jokes.py](../../core/kata_core/storage/jokes.py) is its store. The job runs in core and no worker is involved. Contracts in [api](../api.md).

- [core/kata_core/jokes/sources.py](../../core/kata_core/jokes/sources.py) `JOKE_SOURCES` is the server-side source list (the only place a joke host is named); `get_source(source_id)`; `enabled_sources(csv)` keeps the sources named in `[jokes] sources`, in `JOKE_SOURCES` order; unknown ids are dropped.
- [core/kata_core/jokes/fetch.py](../../core/kata_core/jokes/fetch.py) `JokeFetchError`; `fetch_joke(...)` runs the hardened fetch: https only, JSON content type, byte and time caps, SSRF block, and it reads one field through `_joke_field`.
- [core/kata_core/jokes/sanitise.py](../../core/kata_core/jokes/sanitise.py) `sanitise_joke(raw, max_chars=...)` returns plain text or None; `_strip_controls` removes control characters.
- [core/kata_core/jokes/service.py](../../core/kata_core/jokes/service.py) `request_refill(conn, user_id, cfg, now)` queues `jokes.fetch` unless a fetch is busy or the last one is inside `refill_interval_seconds`; `next_joke(conn)` returns the oldest unserved joke and marks it served.
- [core/kata_core/jokes/job_kinds.py](../../core/kata_core/jokes/job_kinds.py) `JOKES_FETCH_KIND` = `jokes.fetch`; `fetch_handler` fetches, sanitises and stores one joke; registered in `HANDLERS`. `OUTPUT_HOOKS` is empty: no joke text goes through an output hook.
- [core/kata_core/storage/jokes.py](../../core/kata_core/storage/jokes.py) - `put_joke(conn, source_id, text)`, `take_next_joke`, `unserved_count`, `prune(conn, keep)`.
- Routes: [core/kata_core/api/routes/jokes.py](../../core/kata_core/api/routes/jokes.py) - `get_next_joke` (`GET /jokes/next`), `list_sources` (`GET /jokes/sources`); picked up by `include_routers`.

Invariants and gotchas:
- A client never names a URL: the job takes a source id from the server-side list, and the payload carries no joke text.
- Joke text never reaches a job payload or a prompt; [tests/core/test_jokes_isolation.py](../../tests/core/test_jokes_isolation.py) pins that.
- `GET /jokes/next` refills even when it answers 404 `no joke cached`: the 404 is a response, not an exception, so the queued refill commits.
- `[jokes] enabled` false turns the route into 404 `jokes disabled` and the sources list into `[]`.
- Tests: [tests/core/test_api_jokes.py](../../tests/core/test_api_jokes.py), [tests/core/test_jokes_job.py](../../tests/core/test_jokes_job.py), [tests/core/test_jokes_hostile.py](../../tests/core/test_jokes_hostile.py), [tests/core/test_jokes_sanitise.py](../../tests/core/test_jokes_sanitise.py), [tests/core/test_jokes_sources.py](../../tests/core/test_jokes_sources.py), [tests/core/test_jokes_config.py](../../tests/core/test_jokes_config.py), [tests/core/test_joke_cache_schema.py](../../tests/core/test_joke_cache_schema.py), [tests/core/test_jokes_isolation.py](../../tests/core/test_jokes_isolation.py).

## Review and OpenAPI

- [core/kata_core/api/routes/review.py](../../core/kata_core/api/routes/review.py) router `/v1/review`: `GET /v1/review/tree` (`review_tree_route`), `GET /v1/review/concepts` (`review_concepts_route`); `ids` parsed by `_ids`, 422 when not integers.
- [core/kata_core/review/tree.py](../../core/kata_core/review/tree.py) `review_tree(conn, user_id, q, states, concept_ids)` builds the area > topic counts; `review_concepts(...)` returns the sorted rows; `_filtered` applies the shared filters.
- [core/kata_core/storage/concept_rank.py](../../core/kata_core/storage/concept_rank.py) `UNMARKED` (`"new"`), `SortField`, `SortOrder`: the sort fields shared with `GET /concepts/sorted`.
- [core/kata_core/api/openapi_export.py](../../core/kata_core/api/openapi_export.py) `schema_text()` renders the app schema as sorted-key JSON; `main` writes [docs/openapi.json](../openapi.json). [tests/core/test_openapi_export.py](../../tests/core/test_openapi_export.py) fails when the committed file drifts.
- Tests: [tests/core/test_api_review.py](../../tests/core/test_api_review.py), [tests/core/test_review_tree.py](../../tests/core/test_review_tree.py), [tests/core/test_openapi_export.py](../../tests/core/test_openapi_export.py).

## Study (`core/kata_core/study/`)

Schema: [core/migrations/0034_study_core.sql](../../core/migrations/0034_study_core.sql) (with its down file) holds the phase 1 `study_` tables;
[core/migrations/0035_study_goals.sql](../../core/migrations/0035_study_goals.sql) (additive only, with its down file) adds `study_goals`,
`study_goal_concepts`, `study_cold_tests`, `study_transcripts` and `study_offers`.

Pure modules and store modules, split by job: the scheduler (`scheduler`, FSRS-style, `now` passed in), the session planner and profile
adaptation (`session`, `profile`), the attempt writer (`attempts`), known concepts and history (`known`), reports (`reports`), quizzes
(`quizzes`), questions and their rewrite cache (`questions`), grading (`grading`), explain back (`explain_back`), calibration (`calibration`),
misconceptions (`misconceptions`), connections (`connections`) and the model-ask path (`asks`, `prompts`, `lines`, `job_kinds`). Core builds
every prompt and queues a `study.ask` job; the output hook parses the line reply by purpose. Routes live in the `study*` modules under
`core/kata_core/api/routes/` (`study` for attempts, profile, known and the ask poll; `study_reports`, `study_quiz`, `study_explain`, `study_calibration`). The decisions behind the package are in
[docs/decisions.md](../decisions.md).

Phase 2 modules and routes, all per user and under `/v1/study`:
- Goals: [core/kata_core/study/goals.py](../../core/kata_core/study/goals.py) `create_goal` (:83), `list_goals` (:99), `archive_goal` (:113), `import_track_concepts` (:128, resolves the linked track's concept names with `resolve_concept_names` and reports an unmatched count); routes [core/kata_core/api/routes/study_goals.py](../../core/kata_core/api/routes/study_goals.py) prefix `/v1/study/goals` (:32): create, list, archive, import.
- Concept name resolver: [core/kata_core/study/concept_names.py](../../core/kata_core/study/concept_names.py) `resolve_concept_names` (:38) - normalise, alias, canonical, with an unmatched count; used by goals import and the project-check event.
- Daily: [core/kata_core/study/daily.py](../../core/kata_core/study/daily.py) `plan_daily` (:28) - pure planner, 3 lowest-R due or near-due points plus 1 new core goal point with prerequisites met; [core/kata_core/study/daily_session.py](../../core/kata_core/study/daily_session.py) `daily_items` (:79), `answer_daily_item` (:84) build the day with the lazy cold test and answer one item; routes [core/kata_core/api/routes/study_daily.py](../../core/kata_core/api/routes/study_daily.py) prefix `/v1/study/daily` (:30): `GET /v1/study/daily`, `POST /v1/study/daily/items/{point_id}/answer`.
- Cold tests: [core/kata_core/study/cold_tests.py](../../core/kata_core/study/cold_tests.py) `pick_cold_test` (:51) - lazy pick when the daily session is built, one per `[study] cold_test_interval_days` (30), deterministic by user and month; `record_cold_test_answer` (:88) - a fail lowers known to learning with a history row, a pass keeps; the only path that lowers known.
- Transcripts: [core/kata_core/study/transcripts.py](../../core/kata_core/study/transcripts.py) `queue_transcript` (:62) - refuses empty or over `[study] transcript_max_chars`; `apply_reply` (:90) parses `OFFER|name|why` lines and clears the transcript body in the same step it marks it extracted; `accept_offer` (:152), `dismiss_offer` (:175); never writes a kg row. Routes [core/kata_core/api/routes/study_transcripts.py](../../core/kata_core/api/routes/study_transcripts.py) prefix `/v1/study/transcripts` (:25).
- Assistant: [core/kata_core/study/assistant.py](../../core/kata_core/study/assistant.py) `start_conversation` (:180), `post_turn` (:199) - one conversation per mode, mode buttons dispatch by name (explain back, quiz, calibrate, today's five minutes, report wrong), free text gets a tutor reply ([assistant_reply.py](../../core/kata_core/study/assistant_reply.py)); turns never enter a kg row. Routes [core/kata_core/api/routes/study_assistant.py](../../core/kata_core/api/routes/study_assistant.py) prefix `/v1/study/assistant` (:33): conversations, turns.
- `project.check` event: [core/kata_core/events/envelope.py](../../core/kata_core/events/envelope.py) `PROJECT_CHECK_TYPE` (:21) is a known type; [core/kata_core/events/store.py](../../core/kata_core/events/store.py):45-46 calls [core/kata_core/study/project_check.py](../../core/kata_core/study/project_check.py) `parse_project_check` (:48) and `record_project_check` (:74), which write one build attempt per concept and set known with confidence `built` only when the check passed; a failed check never lowers known.
- Study limits come from the `[study]` section ([config/kata.example.toml](../../config/kata.example.toml)): `target_retention` (validated 0.70..0.85 in [core/kata_core/config.py](../../core/kata_core/config.py)), `daily_cap`, `daily_minutes`, `calibration_*`, `misconception_retest_days`, `cold_test_interval_days`, `transcript_max_chars`, `selection_max_chars`; the `study.ask` model classes are `study_quick` and `tutor` ([asks.py](../../core/kata_core/study/asks.py) `TASK_CLASSES`, :22).

## Knowledge graph (`core/kata_core/graph/`)
The graph lives in the `kg_` tables ([core/migrations/0033_kata_graph.sql](../../core/migrations/0033_kata_graph.sql)). Every write adds a `kg_versions` row, and rescans only add or update: nothing is deleted.
- [core/kata_core/graph/normalise.py](../../core/kata_core/graph/normalise.py) - the comparison form of a graph name; the store and the tests both use this one function.
- [core/kata_core/graph/versions.py](../../core/kata_core/graph/versions.py) - the version log: one row per create, update, merge or undo.
- [core/kata_core/graph/concepts.py](../../core/kata_core/graph/concepts.py) - sources, topics, concepts, aliases and edges as upserts with stable ids. A concept resolves through its norm name or an alias, then through `merged_into` to the canonical row.
- [core/kata_core/graph/points.py](../../core/kata_core/graph/points.py) - points: one question and answer on a concept, with its sources and trust. A point is found by its canonical concept, owner and norm question.
- [core/kata_core/graph/contexts.py](../../core/kata_core/graph/contexts.py) - contexts (background text on a concept or topic) and mentions (names a page only mentions; a mention never becomes a concept).
- [core/kata_core/graph/merges.py](../../core/kata_core/graph/merges.py) - merge, undo, and promote or demote of a concept, point or topic. A merge sets `merged_into` and moves nothing; undo clears it. A demoted process step is merged into its process concept.
- Two merge stores exist. The `kg_` graph merges above set `merged_into` on a row and move nothing. The old concept merge store in the storage package (`record_merge`, `undo_merge` in [core/kata_core/storage/concept_merges.py](../../core/kata_core/storage/concept_merges.py)) is per user and non-destructive. Retiring the old store is planned. The e2e test `test_scan_graph_leases_cloud_route_and_stores_the_rows` in [tests/e2e/test_scan_graph_cloud_only_e2e.py](../../tests/e2e/test_scan_graph_cloud_only_e2e.py) asserts the output `prompt_version` against `PROMPT_VERSION` and the output `counts` against `EXPECTED_COUNTS`, so it catches drift from those constants.
- [core/kata_core/graph/reads.py](../../core/kata_core/graph/reads.py) - the topic tree, the concept detail and the page view. A point or context is visible when it is public or owned by the reader; merged rows are not listed.
- [core/kata_core/graph/scan_output.py](../../core/kata_core/graph/scan_output.py) - the `scan.graph` output hook. It stores one page's rows in one savepoint, drops a point whose quote is not on the page text, and resolves an edge end by normalised name or drops the edge.
- [core/kata_core/graph/job_kinds.py](../../core/kata_core/graph/job_kinds.py) - `SCAN_GRAPH_KIND = "scan.graph"`, the job kind the job runner registers with the hook above.
- [core/kata_core/api/routes/graph.py](../../core/kata_core/api/routes/graph.py) - the read routes under `/v1/graph`. The user id always comes from `current_user`; an unknown concept id is a 404.

## Concept model

Area > topic > concept identity, the aliases, the definition line, the ignored list and hard delete. Schema: [core/migrations/0015_concept_model.sql](../../core/migrations/0015_concept_model.sql) (`concept_aliases`, `concepts.definition`, `concepts.added_at`, `concepts.last_viewed_at`, `concept_ignored`) and the data copy in [core/migrations/0016_topic_to_concept.sql](../../core/migrations/0016_topic_to_concept.sql).

- Routes under `/concepts` ([core/kata_core/api/routes/concepts.py](../../core/kata_core/api/routes/concepts.py)): `POST /concepts/{id}/aliases`, `GET /concepts/{id}/aliases`, `PUT /concepts/{id}/definition`, `GET /concepts/ignored`, `PUT` and `DELETE /concepts/{id}/ignore`, `DELETE /concepts/{id}` (hard delete).
- Sorted lists and block state: [core/kata_core/api/routes/concept_lists.py](../../core/kata_core/api/routes/concept_lists.py) (`GET /concepts/sorted`, `POST /concepts/block-state`, `POST /concepts/{id}/viewed`); the rank rules are in [core/kata_core/storage/concept_rank.py](../../core/kata_core/storage/concept_rank.py).
- Marks are keyed by concept id, so a rescan or a reassigned word keeps the mark.
- Graph concept visibility: the topic tree lists a concept only when the reader sees one of its points. A page lists a concept when the reader sees one of its points or contexts, or the reader's own page has a mention of it. A concept turns solid only when one of its points has two distinct sources and those sources come from two distinct users.

## Exam mode sessions

- Routes under `/exam-mode` ([core/kata_core/api/routes/exam_mode.py](../../core/kata_core/api/routes/exam_mode.py), router): `POST /exam-mode/sessions` (start or return the open session), `GET /exam-mode/sessions/{session_id}`, `POST /exam-mode/sessions/{session_id}/end` (idempotent), `POST /exam-mode/sessions/{session_id}/result`, `POST /exam-mode/sessions/{session_id}/signals` (202 queued, 200 for a repeated position, 409 on an ended session, 422 over `max_question_chars`; the text goes to the analysis lane and is never logged).
- [core/kata_core/exam_mode/sessions.py](../../core/kata_core/exam_mode/sessions.py) holds the lazy idle end: every start, get and signal call sets `ended_at` to `last_activity_at` plus `idle_timeout_seconds` when `now - last_activity_at` reaches the timeout. `now` is a parameter; the route calls `datetime.now(UTC)` once.
- The analysis lane is the `get_exam_lane` dependency ([core/kata_core/api/routes/exam_mode.py](../../core/kata_core/api/routes/exam_mode.py)), so tests override it.
- Worker lane routes under `/exam-mode/analysis` ([core/kata_core/api/routes/exam_mode_analysis.py](../../core/kata_core/api/routes/exam_mode_analysis.py), router prefix `/exam-mode/analysis`, same `current_user` auth as `/jobs`): `GET /next` (204 when the lane is empty), `POST /{ticket}/output` (parse and match the model reply, mark the signal `analysed`, complete the ticket, 204), `POST /{ticket}/fail` (one retry, then the signal row is `failed`, 204). For a page item, the output route takes each question's position as `signal_position_floor` minus 1 minus its offset (one below the last, negative, never colliding with client positions); a 422 (wrong shape or a question over `max_question_chars`) completes the page item and queues nothing. Signals of an ended session are still updated. The worker reads these routes through `CoreClient` methods `next_exam_analysis`, `report_exam_analysis`, `fail_exam_analysis` ([worker/kata_worker/core_client.py](../../worker/kata_worker/core_client.py)); a `Job` lease from `/jobs/next` is a separate route and does not carry exam-mode tickets.
- Proposal routes under `/exam-mode` ([core/kata_core/api/routes/exam_mode_proposals.py](../../core/kata_core/api/routes/exam_mode_proposals.py), router): `GET /exam-mode/sessions/{session_id}/proposals` (409 while the session is open), `POST /exam-mode/sessions/{session_id}/proposals/confirm` and `POST /exam-mode/sessions/{session_id}/proposals/dismiss`. Each is a thin wrapper over [core/kata_core/exam_mode/proposals.py](../../core/kata_core/exam_mode/proposals.py): `ProposalError` gives 422, `SessionOpenError` gives 409, another user's session gives 404.
- Their paths and models (`ProposalOut`, `DecisionOut`, `DismissIn`, `ConfirmIn`) are exported to [docs/openapi.json](../openapi.json) ([core/kata_core/api/openapi_export.py](../../core/kata_core/api/openapi_export.py) `main`), and [tests/core/test_openapi_export.py](../../tests/core/test_openapi_export.py) fails when the committed file drifts.
- Extension client: [extension/src/coreClientExamMode.ts](../../extension/src/coreClientExamMode.ts) (free functions over `CoreClient`, one per route above; `postSignal` returns a status outcome (202, 200, 409, 503 and other non-2xx) from `CoreClient.requestStatus` in [extension/src/coreClient.ts](../../extension/src/coreClient.ts), never a throw on 503; the other calls throw as `request` does).
- Tests: [tests/core/test_api_exam_mode.py](../../tests/core/test_api_exam_mode.py) (incl. the request-size 422 cases), [tests/core/test_api_exam_mode_analysis.py](../../tests/core/test_api_exam_mode_analysis.py), [tests/core/test_api_exam_mode_proposals.py](../../tests/core/test_api_exam_mode_proposals.py).

## Exam mode (recorder core)

Exam mode records the questions a user sees in a practice exam, then proposes the weak concepts. It is not the dojo course exam (see "Quiz and exam results"). Contracts in [api](../api.md).

Tables (migration [core/migrations/0025_exam_mode.sql](../../core/migrations/0025_exam_mode.sql), additive only):

- `exam_mode_session` - one row per run: `user_id` (cascade on user delete), `started_at`, `last_activity_at`, `ended_at` NULL while open, `end_reason` (`button` or `idle`), `site_host`, `result_date`, `passed`, `score` (text), `picked_topic_ids` (bigint array). A partial unique index allows at most one open session per user.
- `exam_mode_signal` - one row per captured question: `session_id` (cascade), `position`, `status` (`pending`, `analysed`, `failed`, `skipped`), `topic_id`, `proposed_topic`, `concept_ids`, `proposed_names`, `outcome` (`likely_right`, `likely_wrong`, `unsure`, `unknown`), `created_at`, `analysed_at`; `UNIQUE (session_id, position)`.
- `exam_mode_proposal_decision` - the owner's answer per proposed concept: `session_id` and `proposal_key` as primary key, `decision` (`confirmed` or `dismissed`), `concept_id`, `decided_at`.
- No table holds question text: a question lives only in the lane (RAM) until the worker reports it. Names are capped and sanitised by the caller.

Modules (`core/kata_core/`):

- [exam_mode/lane.py](../../core/kata_core/exam_mode/lane.py) - `AnalysisLane`: in-memory queue of questions for the worker; one lock, `lease` hands each ticket to one worker, time comes in as a parameter.
- [exam_mode/matching.py](../../core/kata_core/exam_mode/matching.py) - parses and validates the model's JSON reply, then matches it read-only to the taxonomy.
- [exam_mode/proposals.py](../../core/kata_core/exam_mode/proposals.py) - groups the weak analysed signals of a closed session into proposals (keys `concept:<id>` or `name:<topic_id or 0>:<lower name>`) and confirms or dismisses them.
- [exam_mode/sessions.py](../../core/kata_core/exam_mode/sessions.py) - session lifecycle and the lazy idle end (`settle_idle`); no timer ends a session.
- [exam_mode/rules.py](../../core/kata_core/exam_mode/rules.py) - `load_rules` checks the rules file (`SHIPPED_RULES_PATH` unless `[exam_mode] rules_path` is set) and `RulesError` marks a bad file; the data file is [exam_mode/default_rules.json](../../core/kata_core/exam_mode/default_rules.json). Served by `get_rules` in the exam_mode router.
- [exam_mode/file_import.py](../../core/kata_core/exam_mode/file_import.py) - `PreviewStore` holds the text-free import preview in RAM with a TTL; `validate_output` checks the worker's parsed questions, `build_preview` makes the preview, and `confirm_preview` is the only writer, called from the confirm route.
- Import routes: [api/routes/exam_mode_import.py](../../core/kata_core/api/routes/exam_mode_import.py) (`post_import`, `get_import`, `confirm_import`); the worker gets the text as a `KIND_IMPORT` lane item.
- Page fallback: `post_page` in [api/routes/exam_mode.py](../../core/kata_core/api/routes/exam_mode.py) queues a `KIND_PAGE` lane item; no table row is written for it.
- [storage/exam_mode.py](../../core/kata_core/storage/exam_mode.py) - table access; functions take the connection and never commit.
- Routes: [api/routes/exam_mode.py](../../core/kata_core/api/routes/exam_mode.py) (sessions, result, signals; request-size caps are the `MAX_*` constants there, over-cap bodies are 422), [api/routes/exam_mode_analysis.py](../../core/kata_core/api/routes/exam_mode_analysis.py) (`/exam-mode/analysis`: next, output, fail), [api/routes/exam_mode_proposals.py](../../core/kata_core/api/routes/exam_mode_proposals.py) (proposals, confirm, dismiss).

Settings (`[exam_mode]` in [config/kata.example.toml](../../config/kata.example.toml)): `idle_timeout_seconds` (10800), `analysis_lease_seconds` (900), `lane_max_items` (200), `max_question_chars` (4000), `max_name_chars` (80). Each has an env override `KATA_EXAM_MODE_<KEY>`; see [configuration](../configuration.md).

Failure modes:

- A core restart drops the lane: queued questions and their text are lost. Sessions and decisions in the database survive.
- Text lives in RAM only and is never logged. A full lane answers 503 and the signal row is `failed`.
- A worker `fail` retries the item once, then the signal row is `failed`.

Invariants and gotchas:

- Only the caller's own sessions are visible: another user's id answers 404.
- Proposals are computed at read time from stored signals; a stored decision wins over the computed one.

## Quiz and exam results

Quiz questions come from allowlisted public pages. Exam results come from the dojo course exam and are confirmed in kata. Migration [core/migrations/0022_quiz_exam.sql](../../core/migrations/0022_quiz_exam.sql) adds `quiz_source` (unique per `url` and `text_sha256`, with `tier`, `licence`, `fetched_at`), `quiz_question` (`choices` jsonb, `answer_index`, `quote`; cascades on source delete), `exam_result` and `exam_result_concept`. Quiz sources and questions are shared by all users; exam results belong to one user.

- Allowlist: [core/kata_core/quiz/allowlist.py](../../core/kata_core/quiz/allowlist.py) `classify(url)` gives tier 1 or 2 for an allowlisted https URL, else None; `exams_allowed(tier)`. Each source keeps its licence ([core/kata_core/quiz/service.py](../../core/kata_core/quiz/service.py) `licence_for`).
- Tier fallback: tier 2 is for use only when tier 1 has too little (rule in docs/decisions.md, section Allowlist tiers for reference sources). `exams_allowed` accepts tier 1 alone; the fallback choice itself is not coded yet.
- Quiz sources storage: [core/kata_core/storage/quiz_sources.py](../../core/kata_core/storage/quiz_sources.py) (module `quiz_sources`) keeps each user's allowed hosts with a status of trusted, pending or removed. `ensure_seeded` adds the default hosts as trusted on first use. `request_pending` adds an unknown host as pending, `trust_source` and `remove_source` change its status, and `allowed_tier` gives the tier of a URL for that user.
- Allowed-sources routes ([core/kata_core/api/routes/quiz.py](../../core/kata_core/api/routes/quiz.py)): `GET /quiz/sources` lists the caller's trusted and pending hosts. `POST /quiz/sources/{source_id}/trust` marks a row trusted; `POST /quiz/sources/{source_id}/revoke` marks it removed (the Settings remove action). Both answer 204, and 404 for a row that is not the caller's.
- Source request `POST /quiz/sources` ([core/kata_core/api/routes/quiz.py](../../core/kata_core/api/routes/quiz.py), 202): a URL off the allowlist answers 400 before any fetch; an unknown host is saved as a pending row for the owner to trust or remove, up to `MAX_PENDING_SOURCES` (100, [core/kata_core/storage/quiz_sources.py](../../core/kata_core/storage/quiz_sources.py):19; `request_pending` ([core/kata_core/storage/quiz_sources.py](../../core/kata_core/storage/quiz_sources.py):62) skips the insert at the cap under a per-user advisory lock, and the route then answers 400 "too many pending sources", [core/kata_core/api/routes/quiz.py](../../core/kata_core/api/routes/quiz.py):149). A trusted host queues the `quiz.fetch` job ([core/kata_core/quiz/job_kinds.py](../../core/kata_core/quiz/job_kinds.py) `fetch_handler`).
- Fetch: [core/kata_core/quiz/fetch.py](../../core/kata_core/quiz/fetch.py) `fetch_text` is the hardened fetch. Quiz sources: https only (service sets it; fetch_text allows http and https). It checks the scheme and the resolved address of each target (`_checked_target`; private addresses fail `_is_public`), accepts only `text/html`, `text/plain` and `application/json`, and an over-size body is an error, not a truncated text.
- Questions: [core/kata_core/quiz/questions.py](../../core/kata_core/quiz/questions.py) `parse_questions(raw, source_text)` accepts strict JSON with 3 to 4 choices, drops a question whose quote is not in the fetched text, and drops a question whose stem gives the answer (`_gives_answer`). The `quiz.generate` output hook ([core/kata_core/quiz/job_kinds.py](../../core/kata_core/quiz/job_kinds.py) `generate_output_hook`) stores the kept questions through `store_questions` ([core/kata_core/quiz/service.py](../../core/kata_core/quiz/service.py)).
- Mini quiz `GET /quiz/mini` ([core/kata_core/api/routes/quiz.py](../../core/kata_core/api/routes/quiz.py)): up to `[quiz] mini_quiz_size` questions, at most 5. Each item holds the question, the choices, the source URL, tier and licence. No answer index.
- Answer check `POST /quiz/answer` ([core/kata_core/api/routes/quiz.py](../../core/kata_core/api/routes/quiz.py)): 404 for an unknown question or a concept the caller cannot see, 422 for a choice that is not one of the question's choices. A correct answer moves a New concept to Learning with evidence `quiz answer`; Known is never set here.
- Exam import `POST /exams/import` ([core/kata_core/api/routes/exams.py](../../core/kata_core/api/routes/exams.py)): stores the dojo exam result as pending and changes no mark. 413 above `[exams] max_import_bytes`; 422 for malformed JSON, non-UTF-8 text or a concept label the caller cannot see ([core/kata_core/exams/service.py](../../core/kata_core/exams/service.py) `import_result`).
- `POST /exams/{id}/confirm` ([core/kata_core/api/routes/exams.py](../../core/kata_core/api/routes/exams.py), `confirm_exam`) marks each listed concept of a pending result Known with source `user` ([core/kata_core/exams/service.py](../../core/kata_core/exams/service.py)); 404 for another user's result, 409 when the result is not pending. `POST /exams/{id}/dismiss` ([core/kata_core/api/routes/exams.py](../../core/kata_core/api/routes/exams.py), `dismiss_exam`) changes no mark.
- [core/kata_core/exams/placement.py](../../core/kata_core/exams/placement.py) `placement_known` sets dojo stage 4 on the course items of confirmed concepts and writes no evidence. No caller exists in `core/kata_core/` yet, so confirming a result does not send the dojo placement answer.

Invariants and gotchas:
- No exam result marks a concept Known without a confirm.
- The client never receives an answer index (`QuestionOut` in [core/kata_core/api/routes/quiz.py](../../core/kata_core/api/routes/quiz.py) has no such field).
- Quiz questions are stored only when their quote is in the fetched text.
- Parse errors: a worker reply that does not parse fails the job with the code `parse_error` (`PARSE_ERROR` in the worker's `providers/base.py`). The outcome's `message` field on `ProviderOutcome` in [core/kata_core/jobs/failure.py](../../core/kata_core/jobs/failure.py) carries the parser's short message, at most 120 characters and never page text.
- Quiz fence strip: `_strip_fence` in [core/kata_core/quiz/questions.py](../../core/kata_core/quiz/questions.py) drops a markdown code fence around the reply; the closing fence line is optional. [tests/worker/test_fence_parity.py](../../tests/worker/test_fence_parity.py) checks that the core and worker read the same data from the same replies.
- Tests: [tests/core/test_quiz_allowlist.py](../../tests/core/test_quiz_allowlist.py), [tests/core/test_quiz_fetch.py](../../tests/core/test_quiz_fetch.py), [tests/core/test_quiz_questions.py](../../tests/core/test_quiz_questions.py), [tests/core/test_quiz_job.py](../../tests/core/test_quiz_job.py), [tests/core/test_quiz_store.py](../../tests/core/test_quiz_store.py), [tests/core/test_quiz_exam_schema.py](../../tests/core/test_quiz_exam_schema.py), [tests/core/test_api_quiz.py](../../tests/core/test_api_quiz.py), [tests/core/test_api_exams.py](../../tests/core/test_api_exams.py), [tests/core/test_exam_parse.py](../../tests/core/test_exam_parse.py), [tests/core/test_exam_placement.py](../../tests/core/test_exam_placement.py), [tests/core/test_exam_results_store.py](../../tests/core/test_exam_results_store.py).
