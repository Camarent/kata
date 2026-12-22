# Scan line format

The model answers a `scan.graph` job with plain text: one tagged line per item. The worker parses it with `parse_scan` in `worker/kata_worker/scan_lines.py` and posts the rows as the job output. The parser is pure: it does no I/O and never fails a job.

## Lines

Each line is `TAG: body`. The tag is the text before the first colon. Fields in a body are separated by `|`, each field is stripped, and an empty field makes the line malformed.

| Tag | Body | Meaning |
|---|---|---|
| `TOPIC` | `a > b > c` | Sets the current topic path. Clears the current concept. Every segment is non-empty. |
| `CONCEPT` | `name` or `name \| alias: x, y` | Sets the current concept. The alias list is optional; each alias is non-empty. |
| `POINT` | `question \| answer \| quote \| level` then optional `\| key: value` fields | A teaching point of the current concept. Needs a current concept. |
| `CONTEXT` | `text` or `text \| scope: public` | A context note on the current concept and topic. |
| `MENTIONED` | `name` | A concept named in the page, with no point of its own. Exactly one field. |
| `EDGE` | `from \| relation \| to` | A link between two concepts. |

A `POINT` whose quote is on the page, or a `CONTEXT` naming a concept, whose concept has no `CONCEPT` row in the same scan fails the page job. The output hook raises, and nothing from the page is stored.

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
TOPIC: Networking > Transport
CONCEPT: Three-way handshake | alias: SYN handshake
POINT: How many packets open a TCP connection? | Three | "SYN, SYN-ACK, ACK" | core | type: recall | scope: public
CONTEXT: Used before any data is sent | scope: public
MENTIONED: TCP
EDGE: Three-way handshake | part of | TCP
```

The `EDGE` line links two concepts. `MENTIONED` adds a name only.
