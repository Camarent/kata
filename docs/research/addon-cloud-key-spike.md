# Spike: extension background calls the Anthropic Messages API directly

Scope: the Chrome host grant is fixed, not optional. The optional-permission path is an open point below.

Date: 2026-12-05. The browser spike test was deleted after this result was recorded; this file is the record.

Question: can the add-on background page call `https://api.anthropic.com/v1/messages` directly, in Chrome and Firefox, with the user's key in extension storage? The spike uses the dummy key `sk-ant-invalid-spike`, so no real key and no cost. A readable `401` with `error.type` `authentication_error` proves the request left the browser and the body reached the page.

## Result

Both browsers pass the main case: the background page gets a readable `401` with `authentication_error`. The build can rely on a direct call from the background page.

| Browser | Version | Main case | Host grant control | Browser-access header control |
|---|---|---|---|---|
| Chrome | 158.0.8127.88 | 401 `authentication_error` | 401 `authentication_error` | 401 `authentication_error` |
| Firefox | 140.0 | 401 `authentication_error` | 401 (not controlled: manifest copy unused) | 401 `authentication_error` |

## Request

Per browser, the background sends:

- method `POST`, URL `https://api.anthropic.com/v1/messages`
- header `x-api-key: sk-ant-invalid-spike` (dummy)
- header `anthropic-version: 2023-06-01`
- header `anthropic-dangerous-direct-browser-access: true`
- header `content-type: application/json`
- body: `model`, `max_tokens: 1`, one user message

The Chrome copy grants `https://api.anthropic.com/*` as a manifest host permission. Firefox loads the built manifest; `https://*/*` is only in `optional_host_permissions` and this spike does not request it, so the Firefox host grant is not controlled.

## Error body

Both browsers return the same JSON body (request id differs per run):

```
{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"},"request_id":"..."}
```

## Controls

- **No host grant.** Chrome: the copy grants no host, and the call still reads 401. Firefox: the manifest copy is not used (Firefox loads the built manifest), so this control proves nothing on Firefox.
- **No browser-access header.** Both browsers still read the 401 body. The header did not decide the outcome in this spike.

## Mutation check

The main case was changed to drop the `anthropic-dangerous-direct-browser-access` header. Both browsers stayed green. The header is not what makes this call readable here. Treat the header as the documented requirement for browser calls, but do not rely on this spike to prove it is needed.

## Open points

- The spike uses an invalid key, so it proves the call path and the error shape, not a successful Messages reply. The first real-key run belongs to the relay build task.
- The spike needs network access to `api.anthropic.com`. Without it, the call fails before the 401 and the main case goes red.
- Optional-permission grant path not exercised: the shipped build uses `optional_host_permissions` with a runtime request, and headless Chrome never answers `permissions.request`. The Chrome copy grants the host as a fixed host permission. The first build task must test the optional path before relying on it.
