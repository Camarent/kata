# Secret-guard diagnosis: scan_classify cloud calls

Date: 2026-12-09. Scope: why the secret guard blocks `scan.classify` cloud calls, and what text the server sends to outside hosts.

Snapshot: the provider files and the guard cited below (`anthropic.py`, `openai.py`, `addon_cloud.py`, `local.py`, `guard.py`) were removed in client-cloud phase 2. The server calls no model now.

## Cause

The block comes from the `high_entropy` rule in the `RULES` table of `core/kata_core/egress/scanner.py`. That rule is a `_Rule` with pattern `_ENTROPY_TOKEN` (20 or more characters from `[A-Za-z0-9+/_=-]`) and `min_entropy` 4.0. `scan()` runs it on any text it is given, with no notion of context.

The `scan.classify` payload is built in `extension/src/coreClient.ts` (`scanClassify`) as JSON: `{"page_key": <page URL without fragment>, "chunks": [...], "taxonomy": ...}`. The worker (`_request` in `worker/kata_worker/handlers/scan_classify.py`) drops `text` and sends that JSON as the user message. The guard (`GuardedProvider._scan` in `worker/kata_worker/providers/guard.py`) scans the system and user text before a cloud call and raises `SecretBlocked` on any finding.

The block is at offset 34 of the user message, kind `high_entropy`. The payload starts with `{"page_key": "` (14 characters), so offset 34 is the 21st character of the `page_key` value. The match is inferred from payload shape, not confirmed on the real block: in the synthetic payload the 20-character prefix `https://course.test.` ends just before the token, so the token sits in the host span, not a path. The real matched text was not read.

Verdict: false positive

Basis: the `page_key` field is the page URL. The reproduction below matches a URL-shaped `page_key` at offset 34 with the same kind. The real blocked job data (jobs 412 to 420) is not readable from the worktree, so the matched text of the real block was not read. The verdict rests on the payload shape and the reproduction, not on the real block.

## Reproduction

Run from the worktree root. `-I` drops the working directory from `sys.path`, so the script adds `.` itself. Command (one line):

```
python3 -I -c "import ast, json, sys; sys.path.insert(0, '.'); from core.kata_core.egress.scanner import scan; src = open('worker/kata_worker/handlers/scan_classify.py').read(); prompts = {n.targets[0].id: ast.literal_eval(n.value) for n in ast.parse(src).body if isinstance(n, ast.Assign) and isinstance(n.targets[0], ast.Name) and n.targets[0].id in ('SCAN_SYSTEM_PROMPT', 'SCAN_CHUNKS_SYSTEM_PROMPT')}; user = json.dumps({'page_key': 'https://course.test.Qx7mP2vL9rT4wB8nZ3kD5sF1', 'chunks': [{'id': 0, 'head': 'Lesson text'}], 'taxonomy': '[]'}); [print(name, [(f.kind, f.offset) for f in scan(text)]) for name, text in [*prompts.items(), ('user', user)]]"
```

The system prompts are parsed with `ast` from the handler source, not imported, because the worker package needs `httpx`, which the system Python lacks. The user message is a synthetic page: `page_key` as above, one chunk with a head, and `taxonomy` `"[]"`. It uses the `json.dumps` form of `_chunk_request`; the real request may carry other keys (not checked).

Expected output (checked):

```
SCAN_SYSTEM_PROMPT []
SCAN_CHUNKS_SYSTEM_PROMPT []
user [('high_entropy', 34)]
```

- System prompts `SCAN_SYSTEM_PROMPT` and `SCAN_CHUNKS_SYSTEM_PROMPT`: no findings.
- User message: one Finding, with fields `kind` `high_entropy` and `offset` 34. The rule is the `high_entropy` entry of `RULES`.

Only the Finding fields `kind` and `offset` are reported; the matched text is never printed.

## Recommended rule change

Shipped in `scan()` in `core/kata_core/egress/scanner.py`: the URL span is scheme plus host only, from `://` to the first `/`, `?`, `#`, whitespace or delimiter. The `high_entropy` rule skips a match only when it lies wholly inside that span. `password_assignment` and `private_key` scan everything. A token in a URL path or query string is scanned (case `url_path_token_blocks`).

Decision: a token in a URL path or query string is scanned. A path token needs entropy at or above `URL_PATH_MIN_ENTROPY` = 4.5 bits per character to count as a finding, in both `core/kata_core/egress/scanner.py` and `extension/src/secretScan.ts`. The floor is raised only for the path span; the host span keeps the rule's own 4.0. The evidence is the dev reply of task 15 (report a6): long mixed-case path slugs measure 4.150 to 4.302 bits per character and pass at 4.5, while the placeholder token in the URL path measures 4.954 and still blocks. A pure hex token tops out at 4.0 bits, so it never blocks alone in a path. Setting the floor to 0 turns three slug cases red, which pins the value.

Trade-off: the floor keeps ordinary slugs clear, but a path token with more than 4.5 bits per character still fails closed with `secret_blocked`. The narrower option, exempting only the `page_key` value of the scan payload, was not taken.

Shared case file `extension/tests/fixtures/secret-scan-cases.json` (task 7 adds):

- name `page_key_url_is_not_a_secret`; text: `{"page_key": "https://course.test.Qx7mP2vL9rT4wB8nZ3kD5sF1", "chunks": [{"id": 0, "head": "Lesson text"}], "taxonomy": "[]"}`; expected: no finding.
- name `high_entropy_token_outside_url_blocks`; text: `token Qx7mP2vL9rT4wB8nZ3kD5sF1`; expected: `high_entropy` at offset 6.

## Server egress inventory

Core makes no model call: no `anthropic`, `openai` or `ollama` import in `core/` (grep of `core/` finds none). Refuted: a claim that core calls a model.

Outbound paths in `core/` (none goes through the guard; the guard only wraps worker providers):

- `LearnClient.put_source` in `core/kata_core/learn/client.py`: PUT of course source bodies to `learn_api.base_url`, an outside host when configured. Sends course text, no model.
- `LearnClient.delete_learn_course` in `core/kata_core/learn/client.py`: sends the learn course id only, to the same outside host.
- `LearnClient.topic_stats` in `core/kata_core/learn/client.py`: GET to `learn_api.base_url` with the learner `sub` (a user id) as the `user` query parameter. No model text. Guard verdict: none.
- `LearnClient.get_build` in `core/kata_core/learn/client.py`: GET of the build status of one course, to `learn_api.base_url`; sends the course id in the path only. Guard verdict: none.
- `LearnClient.delete_course` in `core/kata_core/learn/client.py`: calls `delete_learn_course` with the course id plus `course_prefix`; sends the course id only. Guard verdict: none.
- `LearnClient.learn_id` in `core/kata_core/learn/client.py`: builds `course_prefix` plus the kata id as a string; makes no network call. Listed because the methods above use it.
- All `LearnClient` methods above go through `_call` and `_send` (`self._http.request`).
- `_delete_upstream` in `core/kata_core/api/routes/courses.py`: calls `LearnClient.delete_learn_course`. The file imports `httpx` but uses it only in the `except` clause, so the route sends nothing itself. Verdict: sends the course id through the Learn client; outside host; no course text.
- `TokenSource._discover` and `TokenSource._get_json` in `core/kata_core/learn/credentials.py`: GET of the OIDC discovery document under `oidc.issuer`, an outside host. Sends no user text.
- `TokenSource._request_token` (the `httpx.post` call in `core/kata_core/learn/credentials.py`): POST of client credentials to the token endpoint. Sends credentials only.
- `fetch_text` in `core/kata_core/quiz/fetch.py`: GET of a quiz source URL; sends the URL only, outside host.
- `fetch_joke` in `core/kata_core/jokes/fetch.py`: GET of the joke source URL through `fetch_text`; sends no user text.
- `_http_fetch` in `core/kata_core/auth/oidc.py`: GET of the OIDC keys and discovery URL; sends no user text.
- `post_batch` in `core/kata_term/client.py`: POST of one terminal event batch with `user_sub` and a bearer token. Sends event data. Host is the URL from the environment: core host or outside host depending on configuration (not checked which the deployment uses).
- The call to `post_batch` in `core/kata_term/cli.py`: uses the default `urllib.request.urlopen` opener. Sends the same batch as `post_batch`; same host rule.

Worker (`worker/`) sends text to a model host:

- `AnthropicProvider._send` in `worker/kata_worker/providers/anthropic.py`: POST to the Anthropic API, cloud. Guarded: `build_cloud` returns `guarded(capped(...))`.
- `OpenAIProvider._send` in `worker/kata_worker/providers/openai.py`: POST to an OpenAI-compatible API, cloud. Guarded: `build_openai` returns `guarded(capped(...))`.
- `AddonCloudProvider` in `worker/kata_worker/providers/addon_cloud.py`: the worker queues the prompt as a relay call to core (`enqueue_relay_call`); the add-on posts it to Anthropic from the user's browser. Guarded: `build_addon_cloud` returns `guarded(AddonCloudProvider(...))`.
- `LocalProvider._send` in `worker/kata_worker/providers/local.py`: POST to the local model host, not cloud; not guarded (the guard does not wrap it).
- `fetch` in `worker/kata_worker/modelhost/capabilities.py`: GET of the local model host capability document; sends no user text.
- `CoreClient` in `worker/kata_worker/core_client.py`: sends to the core host, not an outside host.
- `worker/kata_worker/model.py`: imports `httpx`; grep for `httpx.post`, `httpx.Client` and `.post(` finds no send call. Full body not read.

Guard coverage: `guarded()` in `worker/kata_worker/providers/guard.py` (`GuardedProvider`) wraps three cloud providers: Anthropic (`build_cloud`), OpenAI (`build_openai`) and the add-on (`build_addon_cloud`). Local calls are not scanned.

Confirms the brief's claim only in part: worker providers call a model; core does not, and the core outbound paths above carry no model traffic.

Skipped: jobs 412 to 420 data (not in the worktree); the full body of `worker/kata_worker/model.py`; the deployment's `post_batch` host setting.
