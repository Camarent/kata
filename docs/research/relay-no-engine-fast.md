# Relay call answered no_engine within one second

## Observation

In the owner add-on test of 2026-12-14 (the screens are the owner's local copy, not in this checkout; the entry is in the later notes), a relay call answered `no_engine` within about one second. The local model was fine: it answered a full-size scan request in about 11 seconds. The same test showed a separate fault, a stall of about 130 seconds while the service worker was suspended, which is the target of the relay-keepalive stage. The `later.md` entry of that day names call 438 as still unexplained.

The relay-keepalive stage was merged the same day (commit `d7d80c7a`, 2026-12-14 21:23 +0100). The `later.md` entries show the owner test came before that merge, so the build the owner ran is the code before `d7d80c7a`.

## Candidate list

Each candidate is checked against the code and tests read. "Status" is the result.

1. **Failed local probe cached as unusable.** Before `d7d80c7a`, `localUsable` stored the probe result in `EngineCache.probe` even when it failed, and returned the stored `usable` value for `PROBE_CACHE_MS`. One failed probe made every call in the next 30 seconds answer `no_engine` at once, with the local model fine. Status: **real defect, fixed by relay-keepalive.**
2. **Probe fails at once or times out.** `probeModel` aborts after `REQUEST_TIMEOUT_MS` (5000 ms, in `config.ts`), so a timeout takes about 5 seconds and does not fit one second. A refused connection fails at once and gives a fast `no_engine`. Status: possible on its own, but the local model was fine, so no evidence points here.
3. **Probe cache empty after a service worker restart.** `EngineCache` lives in memory. A restart empties it, and the next call probes again. This adds a probe, so it reduces to candidate 2. Status: not a separate cause.
4. **Image request with no cloud key.** `attemptLocal` returns `images` before any probe when `request.images` is not empty. `attemptCloud` returns `cloud` with no key. At `HEAD`, `runEngine` returns `missing: "images"` when the local reason is `images` and the cloud reason is not `permission`. At `d7d80c7a`, the same request returned `missing: "both"`, because that branch did not exist yet. The test is `image_request_without_key_fails_with_images_and_never_fetches_local` in `extension/tests/engine.test.ts`. Status: explains a fast `no_engine` with no probe, but only for a request with images. Whether call 438 carried images is not recoverable.
5. **Engine order read before storage loads.** The `start` function inside `startRelayLoop` reads `loadEngineOrder` once, falls back to `auto` on a failed read, and chooses the lanes. `runEngine` reads `loadEngineOrder` on every call, so the start-of-loop read cannot make one call answer `no_engine`. Status: not a cause.
6. **Saved engine-missing note.** `answerCall` calls `saveEngineMissing` with the `missing` field of the outcome, before `postFailure`. The note records the outcome; it does not decide it. Status: consequence, not a cause.
7. **What relay-keepalive changed.** It changed the wake-up path (`wireRelayAlarm`, `wireKeepalivePort`, `startPanelKeepalive` in `relayKeepalive.ts`), and it also changed the engine decision in `engine.ts`:
   - `localUsable` no longer caches a failed probe (candidate 1 fixed). Test: `failed_probe_is_retried_on_the_next_call` in `extension/tests/engine.test.ts`.
   - `attemptLocal` checks `hasHostPermission` before the probe and returns `local_permission`.
   - `runEngine` names `local_permission` as the missing reason when the local host is not granted.
   Status: **the fix for candidate 1.**

## Verdict

Defect class fixed; cause of call 438 not proven. Fixed by relay-keepalive: commit `d7d80c7a`, test `failed_probe_is_retried_on_the_next_call` in `extension/tests/engine.test.ts`. Candidate 1 fits a one-second `no_engine` with a fine local model, and the code before `d7d80c7a` had it. Candidate 2 also fits the timing, but no evidence points to it.

Not proven: which candidate caused call 438. The verdict rests on the code and the build order, not on the call log.

Not recoverable: the VM core log of 2026-12-14, which holds the call target, whether the request carried images, the probe result and the posted `missing` value for call 438. This task has no access to the VM, and the `later.md` entry for that day records only the 130-second stall. To confirm the verdict, check that log entry; if the log shows a failed probe answered from the cache, candidate 1 is the cause.
