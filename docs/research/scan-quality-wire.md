# Scan wire path: payloads, call sizes, ids, provider choice, panel rows

Research note, no code change. Read: `runConceptScan` (extension/src/conceptScan.ts), `scanClassify` and `scanExtract` (extension/src/coreClient.ts), `_extract_payload` and `extract_output_hook` (core/kata_core/scan/extract.py), `handle` and `_split_payload` (worker/kata_worker/handlers/scan_extract.py), `Router.route` and `_walk` (worker/kata_worker/providers/router.py), `needs_cloud` (removed; was core/kata_core/jobs/needs_cloud.py), `runScan` (extension/src/scanSession.ts), `renderScanTab` (extension/src/sidepanelViews.ts), `ScanResultsView` (removed; was extension/src/ui/panel/scanResults.ts).

## C1: payload fields and call size

`scan.classify` (`scanClassify`): payload `{page_key, text, taxonomy}`. `text` is the page's block texts joined with `\n`; `taxonomy` is a JSON string.

`scan.extract` (`scanExtract`): payload `{area_id, topic_id, blocks: [{blockId, text}], area, topic, known}`. `known` is always `[]` from `runConceptScan`.

Size of one call on a 200-block page. Assumptions (synthetic; real pages differ): every block text is 300 ASCII bytes, and every block id is 3 digits (100 to 299).

Serializer: the worker's `_split_payload` and the model request use Python `json.dumps` with its default separators (`", "` and `": "`). That serializer sets the bytes. Measured on the block shape `{"blockId": "NNN", "text": <300 bytes>}`: 330 bytes per block, plus 2 bytes of `", "` between blocks: 332 per block in the array. Measured by `json.dumps` of the 200-block array: 66400 bytes (200 × 330 + 199 × 2 + 2 brackets). The extension's own compact `JSON.stringify` form is 327 bytes per block, so the compact form is smaller.

The system prompt is 720 bytes (`SCAN_SYSTEM_PROMPT`, measured by reading its literal). The fixed overhead of 810 (system prompt plus an empty `blocks` array and the other payload fields) is carried from the earlier measure. Its other fields were not re-derived here.

| Call | Bytes |
|---|---|
| Worker request for `scan.extract`, all 200 blocks (system prompt 720 + payload, worker `json.dumps`) | 67208 (810 + 66400 − 2) |
| `scan.extract` payload alone (request minus system prompt 720) | 66488 |
| `scan.extract` request with empty `blocks` (fixed overhead, carried) | 810 |
| `scan.extract` request, 15 blocks | 5788 (810 + 4980 − 2) |
| `scan.classify` payload, 200 blocks joined (carried, not re-derived) | 60469 |

Both calls are far over the default `[relay] max_chunk_bytes` of 6144 (config/kata.example.toml). Extract is split by `_split_payload`: at 332 bytes per block, 16 blocks fit one request (810 + 16 × 332 − 2 = 6120 ≤ 6144; 17 blocks is 6452), so 200 blocks need 13 requests. Classify is not traced here: its chunking is unchecked.

## C2: id types

Not a match. The extension sends `blockId` as a string (`ScanExtractInput.blocks`, `ScanBlockOutput.blockId: string`). The core reads `id` and requires an int: `_extract_payload` raises `ValueError("... every block needs an integer id")`. The core writes `blockId` as an int in the output. The worker echoes model ids, which parse as ints.

Effect, by reading only (not run): the core rejects the output at `extract_output_hook`, after the model calls have run. The job fails.

One fix: in `runConceptScan`, send `id` as the block's integer index in `page.blocks` (in `scanExtract`'s payload), and map the returned int `blockId` back to `page.blocks[index].id`.

## C3: provider and model choice

Snapshot of the code before client-cloud phase 2. `needs_cloud`, `Policy`, the `[routing]` chains and `model_name` are removed; the worker's `[targets]` table now picks the target per task class.

- Cloud or local: `needs_cloud` reads `LOCAL_CAPABILITY_SECTION` (`local_capability`) per task class. `needs_cloud_for_kind` calls it, and `core/kata_core/api/deps.py` calls that.
- Worker gate: `Policy.from_config` reads `local_capability` (worker/kata_worker/providers/policy.py); `_walk`, which `Router.route` calls, skips providers via `Policy.allows`; `Policy.from_config` is built in `build_router` (worker/kata_worker/providers/router.py).
- Provider order: `build_router` parses the `[routing]` section (`ROUTING_SECTION`) into chains (`_parse_chain`). `Router.route` calls `_walk`, which tries the chain in order and keeps the first reply.
- Model name: `_configured_model` returns the provider's `model_name` (VisionProvider protocol). `_walk` puts it in `Routed.model`. `_model_label` is used for logs. The config key is `model_name` (`MODEL_NAME_KEY`, worker/kata_worker/providers/models.py).

## C4: "timed out" row and panel lists

- The row is built in `runScan`, inner `scanOne`: after `maxWaitMs`, it returns `{topic: null, reason: "timed out"}` (extension/src/scanSession.ts).
- `isFailedRow` is removed; no code filters the results for display anymore. Failed chunks are counted in the scan strip (`failedChunks` in extension/src/ui/panel/scanStrip.ts, "chunks failed"), not listed. So the "timed out" result is never a list row. It shows as a count.
- The list that showed rows was `ScanResultsView` (removed; was extension/src/ui/panel/scanResults.ts), which mapped `rows` to `ScanRow` in one `ul.rows`. No grouping by topic was found in that file: the "grouped list" wording is unconfirmed. The scan tab now shows the page graph instead: `renderScanTab` (extension/src/sidepanelViews.ts) mounts `renderGraphView` (extension/src/ui/panel/graphView.ts), with a failed scan's banner above it.
