"""The scan_graph prompt keeps each tagging rule the graph parser depends on, and its version is set."""

from __future__ import annotations

import pytest
from kata_worker.handlers import scan_graph

PROMPT = scan_graph.SCAN_GRAPH_PROMPT


def test_prompt_version_is_a_non_empty_string() -> None:
    assert isinstance(scan_graph.PROMPT_VERSION, str)
    assert scan_graph.PROMPT_VERSION != ""


def test_prompt_version_is_scan_graph_2() -> None:
    assert scan_graph.PROMPT_VERSION == "scan-graph-2"


@pytest.mark.parametrize(
    "rule",
    [
        pytest.param("Use exactly these six line tags:", id="six_line_tags"),
        pytest.param("Put the fields of each line in the order given", id="d10_field_order"),
        pytest.param("then optional trailing fields", id="optional_trailing_fields"),
        pytest.param(
            "A claim (X says, according to, or the opinion of a named source) is a POINT with claim: <source>, never a plain fact.",
            id="claim_is_a_point",
        ),
        pytest.param("A taught fact is a POINT, never a CONTEXT.", id="taught_fact_is_a_point"),
        pytest.param(
            "History, uses and examples from history are CONTEXT; worked examples are POINTs.",
            id="history_is_context",
        ),
        pytest.param(
            "A process is a CONCEPT whose steps are concepts linked by EDGE part of.",
            id="process_is_a_concept",
        ),
        pytest.param(
            "A name only mentioned in passing is MENTIONED, not a CONCEPT.",
            id="passing_name_is_mentioned",
        ),
        pytest.param(
            "Scope public only for general knowledge; otherwise scope private, or omit the scope.",
            id="private_rule",
        ),
        pytest.param("A quote is copied verbatim from the page.", id="quote_verbatim"),
        pytest.param("Write lines only, with no prose and no code fence.", id="lines_only"),
        pytest.param(
            "Write each CONCEPT line directly followed by its own POINT lines, and each TOPIC line before its concepts.",
            id="concept_then_points",
        ),
        pytest.param("Separate fields with ' | ' only, never commas.", id="pipe_only"),
        pytest.param(
            "Write the quote as the bare copied text, with no label.", id="quote_no_label"
        ),
        pytest.param("Use the edge kind exactly as listed.", id="edge_kind_exact"),
    ],
)
def test_prompt_keeps_the_tagging_rule(rule: str) -> None:
    assert rule in PROMPT
