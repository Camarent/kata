---
paths: [editor/]
summary: Editor extension (VS Code API, TypeScript) - save poster with local stop patterns, quiet-mark diagnostics, git hook install command, info view stub
---
# editor

## Purpose
Client for the editor signal: a VS Code extension that posts one `editor.save` event to the core each time a document is saved, and shows a quiet mark from the server as an Information diagnostic. It also runs the device hook installer on command. Sources in `editor/src/`; the entry is [editor/src/extension.ts](../../editor/src/extension.ts) ([editor/package.json](../../editor/package.json) has no `main` key; the build writes no `dist`). The build is `tsc --noEmit` ([editor/package.json](../../editor/package.json)); tests are vitest ([editor/package.json](../../editor/package.json)).

## Public surface
- [editor/src/extension.ts](../../editor/src/extension.ts) `activate` registers the install command, the info view, the diagnostics collection and the save listener; `deactivate` (nothing to release).
- Model host commands: [editor/src/extension.ts](../../editor/src/extension.ts) registers each `MODELHOST_COMMAND_KINDS` entry ([editor/src/modelhost.ts](../../editor/src/modelhost.ts): `kata.modelhostUp`, `kata.modelhostUse`, `kata.modelhostMeasure`, `kata.modelhostStatus`) to the local wrapper `runModelhost` ([editor/src/extension.ts](../../editor/src/extension.ts)), which calls `runModelhostJob` ([editor/src/modelhost.ts](../../editor/src/modelhost.ts)); [editor/src/modelhost.ts](../../editor/src/modelhost.ts) `USE_ENGINES` (`ollama`, `strata`, `none`); `payloadFor(kind, engine)`; `runModelhostJob` queues the job and polls its output. The GPU-PC worker runs the job (see [worker](worker.md)).
- [editor/src/extension.ts](../../editor/src/extension.ts) `INSTALL_COMMAND` = `kata.installHooks`; `SAVE_EVENT_NAME` = `save`.
- [editor/src/extension.ts](../../editor/src/extension.ts) `runInstall` runs the installer in the first workspace folder; with no folder it shows a message and does nothing.
- [editor/src/extension.ts](../../editor/src/extension.ts) `postSave` reads settings on each save, calls `postEvent` with the document language and full text, and applies the result only when status is `posted`.
- [editor/src/poster.ts](../../editor/src/poster.ts) `postEvent`; stop check (returns `skipped` before any network call); event body with `payload: { language }` only; request to `${serverUrl}/v1/events` with a Bearer token; errors (network, non-200, non-JSON) return `error` and never throw.
- [editor/src/poster.ts](../../editor/src/poster.ts) `PostResult` = `posted` (with `messages`), `skipped`, or `error` (with `reason`).
- [editor/src/stopPatterns.ts](../../editor/src/stopPatterns.ts) `matchesStop`; an invalid regular expression source is skipped.
- [editor/src/diagnostics.ts](../../editor/src/diagnostics.ts) `QUIET_MARK_MESSAGE` = `Kata: quiet mark`; `applyMessages` sets one Information diagnostic when a `quiet_mark` message is present, else clears the document's diagnostic.
- [editor/src/installHooks.ts](../../editor/src/installHooks.ts) `installHooks` runs `python3 -m kata_device hooks install` in the workspace; `runExecFile` is the default runner over `node:child_process`. Never throws: a failure returns `ok: false` with the reason.
- [editor/src/config.ts](../../editor/src/config.ts) `KataConfig` (`serverUrl`, `stopPatterns`, `oidc`); `readConfig` takes an injected getter and maps a missing or mistyped value to empty.
- [editor/src/oidc.ts](../../editor/src/oidc.ts) `createTokenSource`: client-credentials access token from the token endpoint, cached until 30 s before expiry, dropped on invalidate; `sendWithToken` retries a 401 once with a fresh token. The secret comes from the env var (`kata.oidcSecretEnv`) or secret file (`kata.oidcSecretFile`), never from settings text. Poster and modelhost send this token as the bearer.
- [editor/src/infoView.ts](../../editor/src/infoView.ts) `registerInfoView`; `INFO_TEXT` is the stub text `Kata panel (stub)`.
- Settings and contributions in [editor/package.json](../../editor/package.json): `kata.serverUrl`, `kata.oidcTokenUrl`, `kata.oidcClientId`, `kata.oidcScope`, `kata.oidcSecretEnv`, `kata.oidcSecretFile` (replace the old `kata.token`), `kata.stopPatterns` (regular expressions), command `kata.installHooks`, view `kata.infoView`, activation.
- Server route the poster calls: `POST /v1/events` ([core/kata_core/api/routes/events.py](../../core/kata_core/api/routes/events.py); contract in [docs/api.md](../api.md), section for `POST /v1/events`).

## Key files
- [editor/src/extension.ts](../../editor/src/extension.ts) - activation and the save-to-post wiring.
- [editor/src/poster.ts](../../editor/src/poster.ts) - the one place that builds the event body and calls the server.
- [editor/src/stopPatterns.ts](../../editor/src/stopPatterns.ts) - local stop check, run on the document text before posting.
- [editor/src/diagnostics.ts](../../editor/src/diagnostics.ts) - quiet-mark rendering.
- [editor/src/installHooks.ts](../../editor/src/installHooks.ts) - starts the device installer; the hook files are written by [core/kata_device/hooks.py](../../core/kata_device/hooks.py).
- [editor/src/config.ts](../../editor/src/config.ts) - settings reader.
- [editor/src/modelhost.ts](../../editor/src/modelhost.ts) - model host control commands: payloads, engine list, job polling.
- [editor/src/vscode.d.ts](../../editor/src/vscode.d.ts) - the VS Code API surface the sources use.
- `editor/tests/` - vitest suites for the modules above.

## Invariants and gotchas
- Privacy: no document text leaves the editor. The body carries `type` `editor.save`, `occurred_at`, a random `event_id` and `payload: { language }`. The full text is read only for the stop check ([editor/src/poster.ts](../../editor/src/poster.ts)).
- A document whose text matches any `kata.stopPatterns` entry posts nothing, not even a `skipped` marker on the server. The check is local and runs before the network call.
- The poster never throws. A network error, a non-200 answer or a non-JSON body is `error`; no retry, no queue. Only `posted` updates diagnostics.
- Settings are read on every save, so a change applies without a reload ([editor/src/extension.ts](../../editor/src/extension.ts)).
- Dev dependencies are pinned to exact versions in [editor/package.json](../../editor/package.json); the lock file is [editor/package-lock.json](../../editor/package-lock.json). See [docs/decisions.md](../decisions.md).
- The info view is a stub; the real panel comes in a later task.
- The Node version is not pinned in `editor/`: TODO(verify) (no `engines` field and no `.nvmrc` in `editor/`; the root `.nvmrc` pins Node 26).

## Depends on / used by
- Depends on: VS Code extension host API (`vscode`); Node for `build` and `test` (`npm --prefix editor`); `python3` with the `kata_device` package for the install command; the core `POST /v1/events` route ([docs/api.md](../api.md)). The editor does not read the model config keys (config note in [docs/api.md](../api.md), Configuration).
- Used by: `scripts/dev/check-all.sh --editor` runs (the merge and full modes run the same steps as the `editor` job of `run_parallel`) `npm --prefix editor run build` and `run test:cov` ([scripts/dev/check-all.sh](../../scripts/dev/check-all.sh) `run_editor`); CI runs `npm --prefix editor run build` and `npm --prefix editor test` (no coverage) (`[.github/workflows/ci.yml](../../.github/workflows/ci.yml)`). The browser tier in the same script (`-n auto`, capped by `BROWSER_MAX_WORKERS`) does not change the editor job. The `--setup` step (fresh `.venv` only) installs Python test deps and does not run the editor steps.
