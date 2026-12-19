# Add-on background calls a loopback model: spike

Question: can the MV3 background of the kata add-on call a model server on 127.0.0.1, with only a loopback host permission and the side panel closed?

Answer: yes in Chrome. The manifest entry pins the grant probe only: the calls also succeeded with the entry removed (manual mutation run), so the entry is not shown to be needed for them; cause not isolated. Firefox: both calls succeed, but the loopback grant is not isolated because Firefox defaults already cover loopback.

## Method

- `tests/browser/test_loopback_spike.py` loads the built extension (conftest `driver`) with `http://127.0.0.1/*` as its only host permission (conftest `_extension_with_loopback_grant` edits a copy of the manifest).
- In the background context it runs `fetch` GET `/v1/models`, then POST `/v1/chat/completions` (JSON body), against a fake server on 127.0.0.1 with a random port.
- The fake server records method, path, `Origin` header and body.
- Chrome: the test connects to the service worker's own DevTools socket (`/json/list`, target type `service_worker`) and runs `Runtime.evaluate` with `awaitPromise`.
- Firefox: the background is an event page. The test opens its generated background page (`_generated_background_page.html`) in a tab and runs the calls there.
- The panel (`sidepanel.html`) is never opened; the test asserts it is absent from the open windows (Firefox) or the DevTools targets (Chrome, where a side panel never appears as a window handle).

## Per browser

| Browser | Result | Origin sent |
|---|---|---|
| Chrome | Pass. GET `/v1/models` and POST `/v1/chat/completions` both succeed from the service worker. | None on the GET. `chrome-extension://<extension id>` on the POST. |
| Firefox | Pass. Both calls succeed from the background page. | None on the GET. `moz-extension://<uuid>` on the POST. |

The Origin appears only on the POST because the browser adds it to cross-origin POST requests; a plain GET has none. The fake server logs `OPTIONS` like any other method and none arrived in this run; the spike sends no `Authorization` header, so no preflight was expected.

Grant check: the test asks the background `permissions.contains({origins: ["http://127.0.0.1/*"]})` and requires true with the manifest entry, in both browsers. With the manifest entry removed (negative control, panel never opened, probe only, no model call): Chrome reads false, so the manifest entry pins the grant probe. The model calls were not part of that control: in a manual mutation run they also succeeded with the entry removed. So the entry is not shown to be required for the calls in Chrome, and the test does not prove it is (see Cannot verify). Firefox reads true anyway, so the manifest entry does not isolate the cause in Firefox.

Chrome note: a `Target.attachToTarget` session to the service worker crashed it in this harness (`Inspector.targetCrashed`). The worker's own DevTools socket works; use that.

## Model host (read-only checkout, sibling of this repo)

- Ollama: `compose.yaml` publishes `${OLLAMA_BIND:-127.0.0.1}:11434`, with `OLLAMA_HOST: 0.0.0.0:11434` inside the container only.
- Strata: `compose.yaml` publishes `${STRATA_BIND:-127.0.0.1}:8080` with `API_KEY` from `secrets/strata.key`.
- model-host sets `OLLAMA_ORIGINS` on the Ollama service in `compose.yaml`. Read 2026-12-16: `chrome-extension://*,moz-extension://*,http://localhost,http://127.0.0.1`. The model-host README describes it as the extension schemes plus localhost. Not re-run here: no Ollama binary runs on this box.
- Ollama (from its documentation, not run here): requests with an `Origin` header are checked against `OLLAMA_ORIGINS`. The model-host value above already admits both extension schemes, so the Ollama default list does not matter on that host. On a host without that value, if the extension Origin is refused, the server answers 403; the fix is `OLLAMA_ORIGINS=chrome-extension://*,moz-extension://*` on the Ollama service.
- Strata: no Origin handling is configured in model-host. It requires the `API_KEY` as a bearer token, so the add-on must send `Authorization`. That header makes the request non-simple, so the browser preflights it; the server must answer `OPTIONS`. The spike did not send that header, so it does not show this case.

## MV3 background with the panel closed

Chrome: the service worker answered while no extension page was open. Firefox: the event page ran the calls with only the background page open. Neither test proves the worker wakes on its own after idle: the test evaluates in an already running context.

## Cannot verify

- Ollama and Strata behaviour with an extension Origin: no Ollama or Strata binary runs on this box, so the 403 case and the `OLLAMA_ORIGINS` value are not tested.
- Chrome service worker wake-up and shutdown timing in a real (non-headless) profile.
- The Firefox Origin uuid is the harness's fixed uuid, not a real install's random one.
- Behaviour of a remote (non-loopback) model host, and of `permissions.request` in a real browser: the tests grant the permission in the manifest.
- Chrome: whether the model calls need the manifest loopback entry at all. The manual mutation run (entry removed, `if grant:` forced false in `_extension_with_loopback_grant`) left the calls successful and only flipped the grant probe to false; no test asserts the calls without the entry, so cause not isolated.
- Firefox: why `permissions.contains` reads true for `http://127.0.0.1/*` with no manifest entry. Cause not isolated; the Firefox control does not show the grant is needed.
- The `OPTIONS` preflight with an `Authorization` header (Strata shape): not exercised, the spike sends no such header.
