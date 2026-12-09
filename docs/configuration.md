# Configuration

Settings come from a TOML file ([config/kata.example.toml](../config/kata.example.toml) is the template) and can be
overridden per key with an environment variable named `KATA_<SECTION>_<KEY>`, upper case.
The file path is read from `KATA_CONFIG` when not passed in.

| Key | Default | Env var |
| --- | --- | --- |
| `core.host` | "127.0.0.1" | `KATA_CORE_HOST` |
| `core.port` | 8080 | `KATA_CORE_PORT` |
| `database.host` | "127.0.0.1" | `KATA_DATABASE_HOST` |
| `database.port` | 5432 | `KATA_DATABASE_PORT` |
| `database.name` | "kata_dev" | `KATA_DATABASE_NAME` |
| `database.user` | "kata_dev" | `KATA_DATABASE_USER` |
| `database.password_env` | "KATA_DATABASE_PASSWORD" | `KATA_DATABASE_PASSWORD_ENV` |
| `oidc.issuer` | "" | `KATA_OIDC_ISSUER` |
| `oidc.extension_client_id` | "" | `KATA_OIDC_EXTENSION_CLIENT_ID` |
| `oidc.audience` | "" | `KATA_OIDC_AUDIENCE` |
| `oidc.audiences` | [] | `KATA_OIDC_AUDIENCES` |
| `oidc.jwks_cache_seconds` | 3600 | `KATA_OIDC_JWKS_CACHE_SECONDS` |
| `oidc.jwks_unknown_kid_refresh_seconds` | 300 | `KATA_OIDC_JWKS_UNKNOWN_KID_REFRESH_SECONDS` |
| `oidc.token_typ` | "at+jwt" | `KATA_OIDC_TOKEN_TYP` |
| `oidc.name_claim` | "name" | `KATA_OIDC_NAME_CLAIM` |
| `oidc.username_claim` | "preferred_username" | `KATA_OIDC_USERNAME_CLAIM` |
| `oidc.machine_sub_prefix` | "client-" | `KATA_OIDC_MACHINE_SUB_PREFIX` |
| `oidc.machine_routes` | ["jobs.pull", "jobs.result", "jobs.output", "jobs.fail", "events.ingest", "exam.analysis.next", "exam.analysis.output", "exam.analysis.fail"] | `KATA_OIDC_MACHINE_ROUTES` |
| `oidc.http_timeout_seconds` | 10 | `KATA_OIDC_HTTP_TIMEOUT_SECONDS` |
| `learn_api.base_url` | "" | `KATA_LEARN_API_BASE_URL` |
| `learn_api.token_endpoint` | "" | `KATA_LEARN_API_TOKEN_ENDPOINT` |
| `learn_api.client_id` | "" | `KATA_LEARN_API_CLIENT_ID` |
| `learn_api.client_secret_env` | "KATA_LEARN_API_CLIENT_SECRET" | `KATA_LEARN_API_CLIENT_SECRET_ENV` |
| `learn_api.client_secret_file` | "" | `KATA_LEARN_API_CLIENT_SECRET_FILE` |
| `learn_api.resource` | "" | `KATA_LEARN_API_RESOURCE` |
| `learn_api.audience` | "" | `KATA_LEARN_API_AUDIENCE` |
| `learn_api.topic_stats_scope` | "" | `KATA_LEARN_API_TOPIC_STATS_SCOPE` |
| `learn_api.publish_scope` | "" | `KATA_LEARN_API_PUBLISH_SCOPE` |
| `learn_api.publish_client_id` | "" | `KATA_LEARN_API_PUBLISH_CLIENT_ID` |
| `learn_api.token_leeway_seconds` | 60 | `KATA_LEARN_API_TOKEN_LEEWAY_SECONDS` |
| `learn_api.http_timeout_seconds` | 10 | `KATA_LEARN_API_HTTP_TIMEOUT_SECONDS` |
| `learn_api.course_prefix` | "" | `KATA_LEARN_API_COURSE_PREFIX` |
| `learn_api.open_url_template` | "https://learn.invalid/courses/{learn_course_id}/" | `KATA_LEARN_API_OPEN_URL_TEMPLATE` |
| `learn_api.poll_delay_seconds` | 2 | `KATA_LEARN_API_POLL_DELAY_SECONDS` |
| `learn_api.poll_max_attempts` | 30 | `KATA_LEARN_API_POLL_MAX_ATTEMPTS` |
| `learn_api.topic_stats_path` | "/api/v1/courses/{course}/topic-stats" | `KATA_LEARN_API_TOPIC_STATS_PATH` |
| `learn_api.source_path` | "/api/v1/courses/{course}/source" | `KATA_LEARN_API_SOURCE_PATH` |
| `learn_api.build_path` | "/api/v1/courses/{course}/build" | `KATA_LEARN_API_BUILD_PATH` |
| `learn_api.course_path` | "/api/v1/courses/{course}" | `KATA_LEARN_API_COURSE_PATH` |
| `learn_api.bundle_max_files` | 200 | `KATA_LEARN_API_BUNDLE_MAX_FILES` |
| `learn_api.bundle_max_file_bytes` | 1048576 | `KATA_LEARN_API_BUNDLE_MAX_FILE_BYTES` |
| `learn_api.bundle_max_total_bytes` | 8388608 | `KATA_LEARN_API_BUNDLE_MAX_TOTAL_BYTES` |
| `worker.poll_interval_seconds` | 5 | `KATA_WORKER_POLL_INTERVAL_SECONDS` |
| `worker.request_timeout_seconds` | 30 | `KATA_WORKER_REQUEST_TIMEOUT_SECONDS` |
| `worker.core_url` | "http://127.0.0.1:8080" | `KATA_WORKER_CORE_URL` |
| `worker.core_hosts` | [] | `KATA_WORKER_CORE_HOSTS` |
| `worker.client_id` | "" | `KATA_WORKER_CLIENT_ID` |
| `worker.scope` | "" | `KATA_WORKER_SCOPE` |
| `worker.resource` | "" | `KATA_WORKER_RESOURCE` |
| `worker.client_secret_env` | "KATA_WORKER_CLIENT_SECRET" | `KATA_WORKER_CLIENT_SECRET_ENV` |
| `worker.client_secret_file` | "" | `KATA_WORKER_CLIENT_SECRET_FILE` |
| `term.client_id` | "" | `KATA_TERM_CLIENT_ID` |
| `term.scope` | "" | `KATA_TERM_SCOPE` |
| `term.resource` | "" | `KATA_TERM_RESOURCE` |
| `term.client_secret_env` | "KATA_TERM_CLIENT_SECRET" | `KATA_TERM_CLIENT_SECRET_ENV` |
| `term.client_secret_file` | "" | `KATA_TERM_CLIENT_SECRET_FILE` |
| `jobs.lease_seconds` | 300 | `KATA_JOBS_LEASE_SECONDS` |
| `jobs.max_attempts` | 5 | `KATA_JOBS_MAX_ATTEMPTS` |
| `jobs.runner_poll_seconds` | 5 | `KATA_JOBS_RUNNER_POLL_SECONDS` |
| `jobs.max_output_bytes` | 262144 | `KATA_JOBS_MAX_OUTPUT_BYTES` |
| `scan.classify_pass_bar` | 0.8 | `KATA_SCAN_CLASSIFY_PASS_BAR` |
| `scan.max_candidates` | 5 | `KATA_SCAN_MAX_CANDIDATES` |
| `scan.min_block_chars` | 40 | `KATA_SCAN_MIN_BLOCK_CHARS` |
| `scan.max_blocks_per_job` | 40 | `KATA_SCAN_MAX_BLOCKS_PER_JOB` |
| `model.base_url` | "http://127.0.0.1:11434/v1" | `KATA_MODEL_BASE_URL` |
| `model.model_name` | "local-model" | `KATA_MODEL_MODEL_NAME` |
| `model.timeout_seconds` | 60 | `KATA_MODEL_TIMEOUT_SECONDS` |
| `model.connect_timeout_seconds` | 3 | `KATA_MODEL_CONNECT_TIMEOUT_SECONDS` |
| `model.reasoning_effort` | "" | `KATA_MODEL_REASONING_EFFORT` |
| `retrieval.embedder` | "fake" | `KATA_RETRIEVAL_EMBEDDER` |
| `retrieval.model_name` | "" | `KATA_RETRIEVAL_MODEL_NAME` |
| `retrieval.rrf_k` | 60 | `KATA_RETRIEVAL_RRF_K` |
| `retrieval.candidate_limit` | 50 | `KATA_RETRIEVAL_CANDIDATE_LIMIT` |
| `retrieval.dimensions` | 64 | `KATA_RETRIEVAL_DIMENSIONS` |
| `lesson_check.min_score` | 0.02 | `KATA_LESSON_CHECK_MIN_SCORE` |
| `lesson_check.known_hits` | 3 | `KATA_LESSON_CHECK_KNOWN_HITS` |
| `lesson_check.search_limit` | 5 | `KATA_LESSON_CHECK_SEARCH_LIMIT` |
| `cost.cap_micro_usd` | 2000000 | `KATA_COST_CAP_MICRO_USD` |
| `cost.warn_micro_usd` | 1500000 | `KATA_COST_WARN_MICRO_USD` |
| `cost.estimate_safety_percent` | 150 | `KATA_COST_ESTIMATE_SAFETY_PERCENT` |
| `cost.image_input_tokens` | 1600 | `KATA_COST_IMAGE_INPUT_TOKENS` |
| `smoke.allowed_models` | "claude-haiku-5-5" | `KATA_SMOKE_ALLOWED_MODELS` |
| `smoke.budget_micro_usd` | 500000 | `KATA_SMOKE_BUDGET_MICRO_USD` |
| `smoke_local.models` | "kata-l" | `KATA_SMOKE_LOCAL_MODELS` |
| `smoke_local.case_timeout_seconds` | 180 | `KATA_SMOKE_LOCAL_CASE_TIMEOUT_SECONDS` |
| `smoke_local.warmup_timeout_seconds` | 600 | `KATA_SMOKE_LOCAL_WARMUP_TIMEOUT_SECONDS` |
| `smoke_local.num_ctx` | 8192 | `KATA_SMOKE_LOCAL_NUM_CTX` |
| `routing.tag` | "local,anthropic_addon,anthropic" | `KATA_ROUTING_TAG` |
| `routing.explain` | "local,anthropic_addon,anthropic" | `KATA_ROUTING_EXPLAIN` |
| `routing.summary` | "local,anthropic_addon,anthropic" | `KATA_ROUTING_SUMMARY` |
| `routing.batch` | "local,anthropic_addon,anthropic" | `KATA_ROUTING_BATCH` |
| `routing.generate_course` | "local,anthropic_addon,anthropic" | `KATA_ROUTING_GENERATE_COURSE` |
| `routing.quiz_generate` | "local,anthropic_addon,anthropic" | `KATA_ROUTING_QUIZ_GENERATE` |
| `routing.extract_syllabus` | "local,anthropic_addon,anthropic" | `KATA_ROUTING_EXTRACT_SYLLABUS` |
| `routing.scan_classify` | "local,anthropic_addon,anthropic" | `KATA_ROUTING_SCAN_CLASSIFY` |
| `routing.exam_analyse` | "local,anthropic_addon,anthropic" | `KATA_ROUTING_EXAM_ANALYSE` |
| `routing.scan_extract` | "local,anthropic_addon,anthropic" | `KATA_ROUTING_SCAN_EXTRACT` |
| `routing.vision` | "local,anthropic_addon,anthropic" | `KATA_ROUTING_VISION` |
| `temperature.tag` | 0.0 | `KATA_TEMPERATURE_TAG` |
| `temperature.explain` | "" | `KATA_TEMPERATURE_EXPLAIN` |
| `temperature.summary` | "" | `KATA_TEMPERATURE_SUMMARY` |
| `temperature.batch` | "" | `KATA_TEMPERATURE_BATCH` |
| `temperature.generate_course` | "" | `KATA_TEMPERATURE_GENERATE_COURSE` |
| `temperature.extract_syllabus` | "" | `KATA_TEMPERATURE_EXTRACT_SYLLABUS` |
| `temperature.scan_classify` | 0.0 | `KATA_TEMPERATURE_SCAN_CLASSIFY` |
| `temperature.scan_extract` | 0.0 | `KATA_TEMPERATURE_SCAN_EXTRACT` |
| `temperature.quiz_generate` | "" | `KATA_TEMPERATURE_QUIZ_GENERATE` |
| `temperature.vision` | "" | `KATA_TEMPERATURE_VISION` |
| `temperature.exam_analyse` | "" | `KATA_TEMPERATURE_EXAM_ANALYSE` |
| `targets.tag` | "local" | `KATA_TARGETS_TAG` |
| `targets.explain` | "local" | `KATA_TARGETS_EXPLAIN` |
| `targets.summary` | "local" | `KATA_TARGETS_SUMMARY` |
| `targets.batch` | "local" | `KATA_TARGETS_BATCH` |
| `targets.generate_course` | "local" | `KATA_TARGETS_GENERATE_COURSE` |
| `targets.extract_syllabus` | "local" | `KATA_TARGETS_EXTRACT_SYLLABUS` |
| `targets.scan_classify` | "local" | `KATA_TARGETS_SCAN_CLASSIFY` |
| `targets.scan_extract` | "local" | `KATA_TARGETS_SCAN_EXTRACT` |
| `targets.exam_analyse` | "local" | `KATA_TARGETS_EXAM_ANALYSE` |
| `targets.quiz_generate` | "local" | `KATA_TARGETS_QUIZ_GENERATE` |
| `targets.vision` | "cloud" | `KATA_TARGETS_VISION` |
| `local_capability.tag` | "kata-l" | `KATA_LOCAL_CAPABILITY_TAG` |
| `local_capability.explain` | "kata-l" | `KATA_LOCAL_CAPABILITY_EXPLAIN` |
| `local_capability.summary` | "kata-l" | `KATA_LOCAL_CAPABILITY_SUMMARY` |
| `local_capability.batch` | "kata-l" | `KATA_LOCAL_CAPABILITY_BATCH` |
| `local_capability.generate_course` | "kata-l" | `KATA_LOCAL_CAPABILITY_GENERATE_COURSE` |
| `local_capability.extract_syllabus` | "kata-l" | `KATA_LOCAL_CAPABILITY_EXTRACT_SYLLABUS` |
| `local_capability.scan_classify` | "kata-l" | `KATA_LOCAL_CAPABILITY_SCAN_CLASSIFY` |
| `local_capability.exam_analyse` | "kata-l" | `KATA_LOCAL_CAPABILITY_EXAM_ANALYSE` |
| `local_capability.scan_extract` | "kata-l" | `KATA_LOCAL_CAPABILITY_SCAN_EXTRACT` |
| `local_capability.quiz_generate` | "kata-l" | `KATA_LOCAL_CAPABILITY_QUIZ_GENERATE` |
| `local_capability.vision` | "cloud-only" | `KATA_LOCAL_CAPABILITY_VISION` |
| `models.cloud` | "anthropic" | `KATA_MODELS_CLOUD` |
| `models.local` | "local" | `KATA_MODELS_LOCAL` |
| `provider_local.task_classes` | "tag,explain,summary,batch,generate_course,extract_syllabus,scan_classify,scan_extract,quiz_generate,vision,exam_analyse" | `KATA_PROVIDER_LOCAL_TASK_CLASSES` |
| `provider_local.vision` | false | `KATA_PROVIDER_LOCAL_VISION` |
| `provider_anthropic.task_classes` | "tag,explain,summary,batch,generate_course,extract_syllabus,scan_classify,scan_extract,quiz_generate,vision,exam_analyse" | `KATA_PROVIDER_ANTHROPIC_TASK_CLASSES` |
| `provider_anthropic.base_url` | "https://api.anthropic.com" | `KATA_PROVIDER_ANTHROPIC_BASE_URL` |
| `provider_anthropic.model_name` | "claude-haiku-5-5" | `KATA_PROVIDER_ANTHROPIC_MODEL_NAME` |
| `provider_anthropic.api_key_env` | "KATA_ANTHROPIC_API_KEY" | `KATA_PROVIDER_ANTHROPIC_API_KEY_ENV` |
| `provider_anthropic.timeout_seconds` | 60 | `KATA_PROVIDER_ANTHROPIC_TIMEOUT_SECONDS` |
| `provider_anthropic.max_tokens` | 4096 | `KATA_PROVIDER_ANTHROPIC_MAX_TOKENS` |
| `provider_anthropic.cache_system` | false | `KATA_PROVIDER_ANTHROPIC_CACHE_SYSTEM` |
| `provider_anthropic.vision` | true | `KATA_PROVIDER_ANTHROPIC_VISION` |
| `provider_anthropic_addon.task_classes` | "tag,explain,summary,batch,generate_course,extract_syllabus,scan_classify,scan_extract,quiz_generate,vision,exam_analyse" | `KATA_PROVIDER_ANTHROPIC_ADDON_TASK_CLASSES` |
| `provider_anthropic_addon.key_source` | "addon" | `KATA_PROVIDER_ANTHROPIC_ADDON_KEY_SOURCE` |
| `provider_openai.task_classes` | "" | `KATA_PROVIDER_OPENAI_TASK_CLASSES` |
| `provider_openai.base_url` | "" | `KATA_PROVIDER_OPENAI_BASE_URL` |
| `provider_openai.model_name` | "" | `KATA_PROVIDER_OPENAI_MODEL_NAME` |
| `provider_openai.api_key_env` | "KATA_OPENAI_API_KEY" | `KATA_PROVIDER_OPENAI_API_KEY_ENV` |
| `provider_openai.timeout_seconds` | 60 | `KATA_PROVIDER_OPENAI_TIMEOUT_SECONDS` |
| `provider_openai.max_tokens` | 4096 | `KATA_PROVIDER_OPENAI_MAX_TOKENS` |
| `provider_openai.vision` | false | `KATA_PROVIDER_OPENAI_VISION` |
| `provider_relay.task_classes` | "tag" | `KATA_PROVIDER_RELAY_TASK_CLASSES` |
| `provider_relay.vision` | false | `KATA_PROVIDER_RELAY_VISION` |
| `provider_breaker.cooldown_seconds` | 120 | `KATA_PROVIDER_BREAKER_COOLDOWN_SECONDS` |
| `policy.quiet_mark_enabled` | true | `KATA_POLICY_QUIET_MARK_ENABLED` |
| `policy.quiet_mark_idle_seconds` | 600 | `KATA_POLICY_QUIET_MARK_IDLE_SECONDS` |
| `policy.nudge_enabled` | true | `KATA_POLICY_NUDGE_ENABLED` |
| `policy.nudge_error_threshold` | 3 | `KATA_POLICY_NUDGE_ERROR_THRESHOLD` |
| `policy.nudge_window_seconds` | 900 | `KATA_POLICY_NUDGE_WINDOW_SECONDS` |
| `policy.stop_enabled` | true | `KATA_POLICY_STOP_ENABLED` |
| `policy.stop_error_threshold` | 8 | `KATA_POLICY_STOP_ERROR_THRESHOLD` |
| `policy.rate_limit_seconds` | 300 | `KATA_POLICY_RATE_LIMIT_SECONDS` |
| `policy.late_event_seconds` | 120 | `KATA_POLICY_LATE_EVENT_SECONDS` |
| `trainer.enabled` | true | `KATA_TRAINER_ENABLED` |
| `trainer.command` | ["/opt/trainer/dojo"] | `KATA_TRAINER_COMMAND` |
| `trainer.wasm` | "" | `KATA_TRAINER_WASM` |
| `trainer.web` | "" | `KATA_TRAINER_WEB` |
| `trainer.timeout_seconds` | 120 | `KATA_TRAINER_TIMEOUT_SECONDS` |
| `trainer.max_concepts` | 10 | `KATA_TRAINER_MAX_CONCEPTS` |
| `trainer.max_courses_per_user` | 10 | `KATA_TRAINER_MAX_COURSES_PER_USER` |
| `trainer.learning_start_rung` | 2 | `KATA_TRAINER_LEARNING_START_RUNG` |
| `trainer.min_items` | 5 | `KATA_TRAINER_MIN_ITEMS` |
| `trainer.max_artifact_bytes` | 16777216 | `KATA_TRAINER_MAX_ARTIFACT_BYTES` |
| `trainer.max_progress_bytes` | 4194304 | `KATA_TRAINER_MAX_PROGRESS_BYTES` |
| `knowledge.trainer_step` | 0.1 | `KATA_KNOWLEDGE_TRAINER_STEP` |
| `knowledge.trainer_max_step` | 0.3 | `KATA_KNOWLEDGE_TRAINER_MAX_STEP` |
| `knowledge.known_threshold` | 0.8 | `KATA_KNOWLEDGE_KNOWN_THRESHOLD` |
| `knowledge.learning_threshold` | 0.4 | `KATA_KNOWLEDGE_LEARNING_THRESHOLD` |
| `knowledge.assertion_hold` | 3 | `KATA_KNOWLEDGE_ASSERTION_HOLD` |
| `knowledge.base_known` | 0.9 | `KATA_KNOWLEDGE_BASE_KNOWN` |
| `knowledge.base_learning` | 0.5 | `KATA_KNOWLEDGE_BASE_LEARNING` |
| `knowledge.base_new` | 0.1 | `KATA_KNOWLEDGE_BASE_NEW` |
| `syllabus.enabled` | true | `KATA_SYLLABUS_ENABLED` |
| `syllabus.model_extract` | false | `KATA_SYLLABUS_MODEL_EXTRACT` |
| `syllabus.max_bytes` | 524288 | `KATA_SYLLABUS_MAX_BYTES` |
| `planning.enabled` | true | `KATA_PLANNING_ENABLED` |
| `planning.skim_share` | 0.5 | `KATA_PLANNING_SKIM_SHARE` |
| `planning.words_per_unit` | 400 | `KATA_PLANNING_WORDS_PER_UNIT` |
| `planning.minutes_skip` | 1 | `KATA_PLANNING_MINUTES_SKIP` |
| `planning.minutes_skim` | 5 | `KATA_PLANNING_MINUTES_SKIM` |
| `planning.minutes_practice` | 15 | `KATA_PLANNING_MINUTES_PRACTICE` |
| `planning.minutes_learn` | 30 | `KATA_PLANNING_MINUTES_LEARN` |
| `planning.velocity_window_days` | 14 | `KATA_PLANNING_VELOCITY_WINDOW_DAYS` |
| `modelhost.control_enabled` | false | `KATA_MODELHOST_CONTROL_ENABLED` |
| `modelhost.schedule` | false | `KATA_MODELHOST_SCHEDULE` |
| `modelhost.info_url` | "http://127.0.0.1:11435" | `KATA_MODELHOST_INFO_URL` |
| `modelhost.modelctl_path` | "" | `KATA_MODELHOST_MODELCTL_PATH` |
| `modelhost.modelhost_dir` | "" | `KATA_MODELHOST_MODELHOST_DIR` |
| `modelhost.control_timeout_seconds` | 120 | `KATA_MODELHOST_CONTROL_TIMEOUT_SECONDS` |
| `modelhost.capabilities_timeout_seconds` | 10 | `KATA_MODELHOST_CAPABILITIES_TIMEOUT_SECONDS` |
| `modelhost.capabilities_ttl_seconds` | 300 | `KATA_MODELHOST_CAPABILITIES_TTL_SECONDS` |
| `modelhost.max_text_bytes` | 262144 | `KATA_MODELHOST_MAX_TEXT_BYTES` |
| `exams.max_import_bytes` | 262144 | `KATA_EXAMS_MAX_IMPORT_BYTES` |
| `importing.max_bytes` | 262144 | `KATA_IMPORTING_MAX_BYTES` |
| `quiz.max_fetch_bytes` | 262144 | `KATA_QUIZ_MAX_FETCH_BYTES` |
| `quiz.max_questions_per_source` | 50 | `KATA_QUIZ_MAX_QUESTIONS_PER_SOURCE` |
| `quiz.mini_quiz_size` | 5 | `KATA_QUIZ_MINI_QUIZ_SIZE` |
| `summary.max_text_chars` | 20000 | `KATA_SUMMARY_MAX_TEXT_CHARS` |
| `summary.max_summary_chars` | 2000 | `KATA_SUMMARY_MAX_SUMMARY_CHARS` |
| `reader.enabled` | false | `KATA_READER_ENABLED` |
| `reader.max_file_bytes` | 10485760 | `KATA_READER_MAX_FILE_BYTES` |
| `reader.max_pages` | 50 | `KATA_READER_MAX_PAGES` |
| `reader.min_page_chars` | 40 | `KATA_READER_MIN_PAGE_CHARS` |
| `reader.max_image_side_px` | 1600 | `KATA_READER_MAX_IMAGE_SIDE_PX` |
| `reader.max_image_bytes` | 2097152 | `KATA_READER_MAX_IMAGE_BYTES` |
| `reader.max_images_per_document` | 20 | `KATA_READER_MAX_IMAGES_PER_DOCUMENT` |
| `reader.max_text_chars_per_page` | 20000 | `KATA_READER_MAX_TEXT_CHARS_PER_PAGE` |
| `reader.child_memory_mb` | 1024 | `KATA_READER_CHILD_MEMORY_MB` |
| `reader.child_cpu_seconds` | 30 | `KATA_READER_CHILD_CPU_SECONDS` |
| `reader.wall_seconds` | 60 | `KATA_READER_WALL_SECONDS` |
| `reader.poll_seconds` | 1 | `KATA_READER_POLL_SECONDS` |
| `reader.wait_seconds` | 120 | `KATA_READER_WAIT_SECONDS` |
| `reader.spool_dir` | "/spool" | `KATA_READER_SPOOL_DIR` |
| `jokes.enabled` | true | `KATA_JOKES_ENABLED` |
| `jokes.sources` | "jokeapi" | `KATA_JOKES_SOURCES` |
| `jokes.timeout_seconds` | 10 | `KATA_JOKES_TIMEOUT_SECONDS` |
| `jokes.max_response_bytes` | 16384 | `KATA_JOKES_MAX_RESPONSE_BYTES` |
| `jokes.max_joke_chars` | 300 | `KATA_JOKES_MAX_JOKE_CHARS` |
| `jokes.cache_size` | 50 | `KATA_JOKES_CACHE_SIZE` |
| `jokes.refill_interval_seconds` | 7200 | `KATA_JOKES_REFILL_INTERVAL_SECONDS` |
| `relay.lease_seconds` | 120 | `KATA_RELAY_LEASE_SECONDS` |
| `relay.max_attempts` | 3 | `KATA_RELAY_MAX_ATTEMPTS` |
| `relay.max_request_bytes` | 8192 | `KATA_RELAY_MAX_REQUEST_BYTES` |
| `relay.max_chunk_bytes` | 6144 | `KATA_RELAY_MAX_CHUNK_BYTES` |
| `relay.max_answer_bytes` | 65536 | `KATA_RELAY_MAX_ANSWER_BYTES` |
| `relay.timeout_seconds` | 15 | `KATA_RELAY_TIMEOUT_SECONDS` |
| `relay.max_tokens` | 4096 | `KATA_RELAY_MAX_TOKENS` |
| `relay.presence_window_seconds` | 20 | `KATA_RELAY_PRESENCE_WINDOW_SECONDS` |
| `exam_mode.idle_timeout_seconds` | 10800 | `KATA_EXAM_MODE_IDLE_TIMEOUT_SECONDS` |
| `exam_mode.analysis_lease_seconds` | 120 | `KATA_EXAM_MODE_ANALYSIS_LEASE_SECONDS` |
| `exam_mode.lane_max_items` | 200 | `KATA_EXAM_MODE_LANE_MAX_ITEMS` |
| `exam_mode.max_question_chars` | 4000 | `KATA_EXAM_MODE_MAX_QUESTION_CHARS` |
| `exam_mode.max_name_chars` | 80 | `KATA_EXAM_MODE_MAX_NAME_CHARS` |

When `learn_api.token_endpoint` is set it beats discovery: the deployed Pocket ID discovery document lists an internal container URL that a caller outside the compose network cannot reach, so the owner's host config sets the public `<IdP public URL>/api/oidc/token`. Either way the endpoint is checked before any request (`checked_endpoint` in [core/kata_core/learn/credentials.py](../core/kata_core/learn/credentials.py)): it must be an absolute `https` URL with a host and no user info; plain `http` is accepted only for a loopback host (tests, local dev). Anything else raises `TokenError`. A token endpoint taken from the discovery document must also be on the same host as `oidc.issuer`; otherwise core refuses it, because the client secret is sent there. A configured `learn_api.token_endpoint` may name another host (for example the internal Pocket ID URL). The same check (`checked_endpoint`) also runs on `oidc.issuer` before the discovery request and on `learn_api.base_url` before each learn call, so the bearer token is never sent over plain `http` to a non-loopback host; a bad `base_url` raises `Misconfigured`.

Defaults are the values in [config/kata.example.toml](../config/kata.example.toml). The example values are placeholders.

The worker authenticates with `worker.client_id` and its client secret; there is no token env setting.

## Learn platform secrets and clients

Pocket ID OIDC is the only sign-in method. Config holds names and ids only; a client secret never appears in a config file, a log or an error.

- Secret lookup ([core/kata_core/learn/credentials.py](../core/kata_core/learn/credentials.py), `load_client_secret`): the env var named by `client_secret_env` wins; when that env var is unset or empty, the file named by `client_secret_file` is read. Neither set is an error that names the keys, not the values.
- `[learn_api]` is the kata client of learn-platform: `client_id`, `client_secret_env` (default `KATA_LEARN_API_CLIENT_SECRET`) or `client_secret_file`. Topic-stats calls use `topic_stats_scope`; course publish calls use `publish_scope` and `publish_client_id` (empty = `client_id`).
- `[term]` takes its own client-credentials client: `client_id`, `scope`, `resource`, and its secret env or file. `[worker]` reuses the learn client: `client_id` is set to the learn client id in the host config (empty fails the token fetch), and its secret comes from `worker_token` (`deploy/secrets/worker_token`).
- The machine token `sub` starts with `[oidc] machine_sub_prefix` (default `client-`). A machine token may call only the `[oidc] machine_routes` list; every other route gets 403.
- `[learn_api] base_url` empty turns the learn integration off: topic stats answer 404 and no publish job is queued.

## Models: generic names, provider sections and vision

`[models]` maps the generic names `cloud` and `local` to a provider name (`cloud = "anthropic"`,
`local = "local"`). A `[routing]` chain entry resolves in this order, first match wins:

1. a literal `model_name` of a provider section (`[model]` for local, `[provider_<name>]` for the rest);
2. the generic names `cloud` and `local`, through `[models]`;
3. a provider name: `local`, `anthropic`, `openai` or `relay`.

Any other entry is a config error. The literal wins, so an explicit model name beats a generic name.
The literal check only looks at each provider's configured `model_name`; an arbitrary string is not a
model name. A task class can also name a model directly in `[routing]`.

`[provider_openai]` is an OpenAI-compatible cloud provider. `base_url` and `model_name` are set in the
host config only. The bearer token lives only in the env var that `api_key_env` names (default
`KATA_OPENAI_API_KEY`), fed from the secret store (`deploy/secrets/`). It never appears in config,
logs or the usage ledger, and never in a committed file. The base URL is trusted from the host config: no private-address check is made on
it. The private-address block stays on the page and quiz fetches.

A model with no pinned price is handled per provider. `[provider_openai]` allows it: the call runs
uncapped, one log line says the cost is unknown, and nothing is spent in the ledger. `[provider_anthropic]`
refuses it: the provider raises `PricingError` before the call, so the cap can always be enforced.

Vision is a flag per provider section (`vision` in `[provider_local]`, `[provider_anthropic]`,
`[provider_openai]`). That flag is the default for every model of the provider. Default `false`; there
is no auto-detection. A `[model_vision]` table overrides it per model: its keys are literal model
names (quote names with dots, e.g. `"qwen2.5-vl" = true`), and a listed model uses its own value;
an unlisted one uses the provider flag. The reader refuses a model that is not vision-capable and
says so.

The literal-name rule holds wherever a setting names a model: in `[routing]` a literal model name wins
over a generic name (`cloud`, `local`). `[model_vision]` keys are literal model names only; generic
names do not apply there.

## Behaviour of the settings

- `trainer.max_courses_per_user` caps the courses one user can hold. `POST /v1/courses` refuses a new course above the cap. `0` means unlimited.
- Course names are unique per user. The side panel lists, creates and deletes courses.
- Each task class tries its `[routing]` chain in order. The cloud is always the last link of a chain: the default chain is `local,anthropic`, local models first, then the cloud. A provider serves a class only when its `task_classes` lists that class.
- The cloud is on when its token is set (`provider_anthropic.api_key_env`, default `KATA_ANTHROPIC_API_KEY`). Without a token, a job that needs the cloud is refused with HTTP 409 `needs_cloud` before it is queued.
- One worker program runs on the GPU machine next to Ollama. It polls core over outbound HTTP every `worker.poll_interval_seconds`, using the URL in `worker.core_url` and an OAuth bearer token fetched with `worker.client_id` and the secret from the env var `worker.client_secret_env` or the file `worker.client_secret_file` (token source: `kata_core.learn.credentials`).
- The `relay` provider sends a chat call to the user's add-on instead of a local server. It is on for a task class only when `relay` is in that class's `[routing]` chain and `provider_relay.task_classes` lists the class. The worker waits at most `relay.timeout_seconds` for the answer; a timeout, an offline add-on or a failed call falls through to the next provider in the chain.
- The relay request is a JSON chat body: `messages` (system and user), `max_tokens`, and `temperature` only when set. It names no model. `relay.max_tokens` (default 4096, env `KATA_RELAY_MAX_TOKENS`) sets that `max_tokens`. When the saved model name of the add-on is empty, the add-on supplies the model: it asks its local server for the first model name and fills it in. A body that already names a model is sent unchanged.
- `relay.lease_seconds` and `relay.max_attempts` bound one relay call's lease and re-leases. `relay.max_request_bytes` and `relay.max_answer_bytes` cap the chat request and the answer; a call over a cap is refused with HTTP 413. `relay.max_chunk_bytes` is the worker's own cap on one request of a scan job: the `scan.extract` and `scan.classify` handlers split or cut a larger payload to fit it (the blocks of a split `scan.extract` are joined in input order; one failed request fails the job). It is not the relay's 413 cap.
- The worker runs as the owning user, never as root. It accepts only a fixed allow-list of subcommands.
- The control jobs `modelhost.up`, `modelhost.use`, `modelhost.measure` and `modelhost.status` go through the same job queue as the other jobs.
- `cost.cap_micro_usd` caps each user's daily spend in micro-USD, and `cost.warn_micro_usd` sets the level at which a warning is raised.
- Each intervention in `[policy]` (quiet mark, nudge, stop) has an `*_enabled` switch and a threshold: `*_error_threshold` or `*_seconds`, set per intervention.
- `provider_<name>.task_classes` lists the task classes that provider may serve. The provider policy flags apply per provider and per task class.
