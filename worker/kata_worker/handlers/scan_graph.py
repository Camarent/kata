"""Job kind `scan.graph`: ask the router for the graph lines of one page, post the parsed rows as the job output, or fail the job.

The payload carries the page `text`. The model answers with tagged lines (D10), which kata_worker.scan_lines
parses into rows; a malformed line is counted in bad_lines and the job still completes.
"""

from __future__ import annotations

import json
import logging
from typing import TYPE_CHECKING, Any

from kata_worker.chunk import request_bytes
from kata_worker.config import worker_config
from kata_worker.core_client import CoreError
from kata_worker.handlers.scan_extract import SCAN_CLASS
from kata_worker.providers.base import failure_detail, reason_code
from kata_worker.scan_call_log import CallLog, log_scan_job
from kata_worker.scan_lines import Row, parse_scan

if TYPE_CHECKING:
    from kata_worker.core_client import CoreClient, Job
    from kata_worker.providers.router import Router

KIND = "scan.graph"
PROMPT_VERSION = "scan-graph-2"
PARAGRAPH_SEPARATOR = "\n\n"
SCAN_GRAPH_PROMPT = (
    "You read one course page for a trainer and write its knowledge graph as tagged lines, one item per line. "
    "Use exactly these six line tags: "
    "TOPIC: <area> > <topic>; "
    "CONCEPT: <name>; "
    "POINT: <question> | <answer> | <quote> | <core or detail>, then optional trailing fields "
    "type: <recall, why, apply or compare>, claim: <source>, scope: <public or private>; "
    "CONTEXT: <text>, then an optional scope: <public or private> field; "
    "MENTIONED: <name>; "
    "EDGE: <from> | <part of, requires, example of or related> | <to>. "
    "Put the fields of each line in the order given, separated by ' | '. "
    "A claim (X says, according to, or the opinion of a named source) is a POINT with claim: <source>, never a plain fact. "
    "A taught fact is a POINT, never a CONTEXT. "
    "History, uses and examples from history are CONTEXT; worked examples are POINTs. "
    "A process is a CONCEPT whose steps are concepts linked by EDGE part of. "
    "A name only mentioned in passing is MENTIONED, not a CONCEPT. "
    "Scope public only for general knowledge; otherwise scope private, or omit the scope. "
    "A quote is copied verbatim from the page. "
    "Write lines only, with no prose and no code fence. "
    "Write each CONCEPT line directly followed by its own POINT lines, and each TOPIC line before its concepts. "
    "Separate fields with ' | ' only, never commas. "
    "Write the quote as the bare copied text, with no label. "
    "Use the edge kind exactly as listed."
)

log = logging.getLogger(__name__)


def _page_text(payload: str) -> str:
    """Read the page `text` from the job payload.

    Raise TypeError when the payload has no text field; `json.loads` raises ValueError on text that is not JSON.
    """
    data = json.loads(payload)
    text: Any = data.get("text") if isinstance(data, dict) else None
    if not isinstance(text, str):
        raise TypeError("scan.graph payload lacks a text field")
    return text


def _parts(text: str, cap: int) -> list[str]:
    """The text as one part when its request fits the cap, else paragraph-packed parts that each fit.

    Raise ValueError when one paragraph alone is over the cap: the page cannot be cut at a paragraph boundary.
    """
    if request_bytes(SCAN_GRAPH_PROMPT, text) <= cap:
        return [text]
    groups: list[list[str]] = []
    current: list[str] = []
    for paragraph in text.split(PARAGRAPH_SEPARATOR):
        if request_bytes(SCAN_GRAPH_PROMPT, paragraph) > cap:
            raise ValueError(
                "a paragraph of the page alone is over the relay cap; send a page with shorter paragraphs"
            )
        if (
            current
            and request_bytes(SCAN_GRAPH_PROMPT, PARAGRAPH_SEPARATOR.join([*current, paragraph]))
            > cap
        ):
            groups.append(current)
            current = []
        current.append(paragraph)
    groups.append(current)
    return [PARAGRAPH_SEPARATOR.join(group) for group in groups if any(group)]


def handle(job: Job, router: Router, client: CoreClient) -> None:
    """Route the page text for one leased job, parse the reply lines, post rows and counts as its output, or fail the job.

    A page over `[relay] max_chunk_bytes` goes out as several requests, cut at paragraph boundaries; rows
    keep the page order and bad_lines is summed over the replies. One failed request fails the whole job.
    """
    cap = int(worker_config().get("relay", "max_chunk_bytes"))
    counted = CallLog(router)
    try:
        rows: list[Row] = []
        bad_lines = 0
        engine = ""
        for part in _parts(_page_text(job.payload), cap):
            routed = counted.route(SCAN_CLASS, SCAN_GRAPH_PROMPT, part)
            scan = parse_scan(routed.reply)
            rows.extend(scan["rows"])
            bad_lines += scan["bad_lines"]
            engine = routed.engine
    except CoreError:
        raise  # a ledger call failed inside the router: run_forever logs it and goes on
    except Exception as exc:  # noqa: BLE001 - a model or payload failure must fail this job, not stop the worker
        log.warning("job %s failed while extracting the page graph: %s", job.id, exc)
        client.fail(job.id, reason_code(exc), failure_detail(exc))
        return
    finally:
        log_scan_job(KIND, job, counted)
    log.info("job %s extracted %d graph rows, %d bad lines", job.id, len(rows), bad_lines)
    client.output(
        job.id,
        {"rows": rows, "bad_lines": bad_lines, "prompt_version": PROMPT_VERSION, "engine": engine},
    )
