# Scan line format

The model answers a `scan.extract` job with plain text: one tagged line per item. The worker parses it with `parse_extraction_counted` in `worker/kata_worker/handlers/scan_extract.py`, whose row parsers (`parse_point`, `parse_context`, `parse_mentioned`, `parse_edge`) live in `worker/kata_worker/scan_lines.py`, and posts the blocks with their concepts and rows as the job output; the core's extract hook stores the rows. The parsers are pure: they do no I/O and never fail a job.

## Lines

Each line is `TAG: body`. The tag is the text before the first colon. Fields in a body are separated by `|`, each field is stripped, and an empty field makes the line malformed.

| Tag | Body | Meaning |
|---|---|---|
| `BLOCK` | `<block id>` | Starts the block with this integer id; the row lines after it belong to it. Clears the current concept. |
| `CONCEPT` | `word \| name \| definition` then optional `\| candidate: name` (repeat), `\| same_as: known name \| confidence: 0 to 1` | A concept the block teaches. Needs a current block. |
| `POINT` | `question \| answer \| quote \| level` then optional `\| key: value` fields | A teaching point of the current concept. Needs a current concept. |
| `CONTEXT` | `text` or `text \| scope: public` | A context note on the current concept. A CONTEXT before the first CONCEPT of a block goes to the topic, not to a concept. |
| `MENTIONED` | `name` | A concept named in the page, with no point of its own. Exactly one field. |
| `EDGE` | `from \| relation \| to` | A link between two concepts. |

A row line before any valid `BLOCK` line, or a row naming a concept with no `CONCEPT` row in its block, is dropped and counted in `bad_lines`; the core's row store rolls back a bad row alone and counts it in `bad_lines` too, so one bad row stores nothing but does not fail the part.

Rules for the fields:

- `level` is `core` or `detail`, in any letter case (`Core` is `core`).
- The `quote` field may start with a `quote:` label in any letter case; the label is dropped before the quote is kept. An empty quote after the label is malformed.
- `POINT` optional keys are `type`, `claim` and `scope`. Each key appears at most once.
- `type` is `recall`, `why`, `apply` or `compare`. The default is `recall`.
- `claim` is free text: the source of a claim, kept as written.
- `scope` is `public` or `private`. An unknown scope means `private`, on `POINT` and `CONTEXT` alike.
- `EDGE` relation is one of `part of`, `requires`, `example of` or `related`. The phrase `related to` is read as `related`. Other relation text is malformed.

## Lines the parser skips

- Blank lines, code fences, prose lines and lines with an unknown tag are skipped and not counted.
- A line with a known tag and a bad body is malformed. The parser drops it and counts it in `bad_lines`.

## Example

```
BLOCK: 3
CONCEPT: handshake | Three-way handshake | The exchange that opens a TCP connection
POINT: How many packets open a TCP connection? | Three | "SYN, SYN-ACK, ACK" | core | type: recall | scope: public
CONTEXT: Used before any data is sent | scope: public
MENTIONED: TCP
EDGE: Three-way handshake | part of | TCP
```

The `EDGE` line links two concepts. `MENTIONED` adds a name only.
