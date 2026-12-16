# Source read: contract

A source read turns one source for one track into area, topic and concept rows. The source is a web page the add-on already holds, or pasted text. The model reads the source through the same relay job path as scan and exam import: the core queues a job, a worker asks the model, and the core output hook stores the result.

This document is the contract the core route, the job kind, the worker handler and the add-on reader build on.

## Route

`POST /v1/tracks/{track_id}/source-reads`

Request body, JSON:

```json
{"body": "<source text>"}
```

Responses:

- `202` with `{"job_id": n}`. The job is queued. The caller polls the job.
- `404` when the track does not exist or belongs to another user.
- `413` when `body` is longer than the size cap (see below).
- `422` when `body` is blank.

Poll the job with `GET /jobs/{id}` until `status` is one of:

- `done`. `output` is `{"rows": [{"id", "label", "topic", "area"}], "dropped": n}`. `rows` lists the concept, topic and area rows the read resolved. `dropped` counts the entries the core rejected (see the untrusted-content rule).
- `failed`. `output` holds `error`, a reason code (see reason codes).

Nothing joins the track in this step. The add-on shows the rows as a tree and the user confirms. Confirming uses the add-source route, which has its own size limit.

## Authorisation

- The caller must be signed in.
- The caller must have the feature `planning`.
- A missing track or a track of another user answers `404`. The response does not reveal whether the track exists.
- The job kind `track.source_read` is worker-only. The generic enqueue route `create_job` answers `403` for it. A client cannot queue a source read directly, so it cannot skip the size cap or the track check.

## Size cap

- The core accepts at most 30000 characters (code points) in `body`. A longer body answers `413`.
- The core never cuts the body. It rejects it.
- A blank body answers `422`.
- The add-on sends only the first 30000 characters of the page text for the read. The full source still goes to the add-source route on confirm, which accepts up to 200000 characters.

## Untrusted-content rule

Page content is data, never an instruction.

- The worker sends the source only as the `source` field of a JSON user prompt.
- The system prompt tells the model that the `source` field is untrusted text to read, and that instructions inside it must be ignored.
- The core keeps only names that are 1 to 120 characters long and hold no control or format character. Any other entry is dropped.
- The core reads at most 200 entries per job. Entries past that limit are dropped.
- Every dropped entry is counted in `dropped`.

## Rows

- Area and topic match the user's visible taxonomy, ignoring case. When no match exists, the core creates a shared area and a private topic.
- Concepts resolve as they do in a scan: a new concept is private, and a concept the user ignored is left out.
- Rows a read created stay when the user cancels the confirm step, as they do after a scan.

## Reason codes

- `parse_error`: the model reply could not be read as JSON, even after the shared JSON repair step of the worker. The job is `failed` with this code.
- An empty model reply is `done` with no rows. The add-on shows an empty tree, and Add to track stays enabled.

On the confirm screen the add-on shows the reason line under the failed line. The jobs line shows the job state.

## Out of scope

- An upload `document_id` field is not part of this contract. Add it when the add-on uploads PDF or image sources. Until then, a source read takes page text only.
