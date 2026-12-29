"""The scan.extract handler: routed concept extraction, blocks as output, failures fail the job."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, cast

import pytest
from fakes.fake_provider import FakeProvider, fake_router
from kata_core.config import EXAMPLE_PATH, Config, load_config
from kata_core.model_routing import load_routing, resolve_chain
from kata_worker import model_retry
from kata_worker.chunk import request_bytes
from kata_worker.core_client import CoreClient, CoreError, Job
from kata_worker.handlers import load_handlers
from kata_worker.handlers import scan_extract as scan_handler
from kata_worker.providers.base import ProviderError
from kata_worker.providers.router import Router, build_router

PAYLOAD = json.dumps(
    {
        "area": "networking",
        "topic": "TCP",
        "blocks": [{"id": 1, "text": "SYN-ACK starts the handshake."}],
        "known": ["Three-way handshake"],
    }
)
RELAY_PROMPT_MAX_BYTES = 3200  # bytes: size limit of the scan system prompt sent over the relay
OUTPUT_META = {"engine": "local", "bad_lines": 0, "prompt_version": "scan-extract-3"}
BLOCKS = [
    {
        "id": 1,
        "concepts": [
            {
                "word": "SYN-ACK",
                "name": "Three-way handshake",
                "definition": "Connection setup in three steps.",
                "candidates": [],
            }
        ],
        "rows": [],
    }
]


@dataclass
class FakeClient:
    """Records the calls a handler makes on the core client."""

    outputs: list[tuple[int, dict[str, Any]]] = field(default_factory=list)
    usages: list[tuple[int, Any]] = field(default_factory=list)
    failed: list[int] = field(default_factory=list)
    # Each fail call with its reason code and detail, in call order.
    fail_calls: list[tuple[int, str | None, list[dict[str, str]] | None]] = field(
        default_factory=list
    )

    def output(self, job_id: int, obj: dict[str, Any]) -> None:
        """Record the output without its `usage`, which goes to `usages`."""
        self.usages.append((job_id, obj.get("usage")))
        self.outputs.append((job_id, {key: value for key, value in obj.items() if key != "usage"}))

    def fail(
        self, job_id: int, error: str | None = None, detail: list[dict[str, str]] | None = None
    ) -> None:
        self.failed.append(job_id)
        self.fail_calls.append((job_id, error, detail))


@dataclass
class CoreErrorRouter:
    """A router whose ledger call fails: route raises CoreError."""

    def route(self, task_class: str, system: str, user: str, *, skip_local: bool = False) -> None:
        raise CoreError("ledger down")


def _concept_line(concept: dict[str, Any]) -> str:
    line = f"CONCEPT: {concept['word']} | {concept['name']} | {concept['definition']}"
    for candidate in concept["candidates"]:
        line += f" | candidate: {candidate}"
    same_as = concept.get("same_as")
    if same_as is not None:
        line += f" | same_as: {same_as['name']} | confidence: {same_as['confidence']}"
    return line


def _reply(blocks: list[dict[str, Any]]) -> str:
    lines: list[str] = []
    for block in blocks:
        lines.append(f"BLOCK: {block['id']}")
        lines.extend(_concept_line(concept) for concept in block["concepts"])
    return "\n".join(lines)


def _job() -> Job:
    return Job(id=12, payload=PAYLOAD, kind=scan_handler.KIND)


def _concept(**overrides: Any) -> dict[str, Any]:
    concept: dict[str, Any] = {
        "word": "Three-way handshake",
        "name": "Three-way handshake",
        "definition": "Connection setup in three steps.",
        "candidates": [],
    }
    concept.update(overrides)
    return concept


def test_registry_discovers_scan_extract_handler() -> None:
    assert load_handlers()[scan_handler.KIND] is scan_handler.handle


class _RelayAbsent:
    """Stands in for the relay: build_router only passes it to the client providers, never calls it."""


def _config_with_local_enabled(local_enabled: bool) -> Config:
    cfg = load_config(EXAMPLE_PATH, env={})
    models = {**cfg.sections["models"], "local_enabled": local_enabled}
    return Config(sections={**cfg.sections, "models": models})


def _build(cfg: Config) -> Router:
    return build_router(cfg, cast(CoreClient, _RelayAbsent()))


def test_scan_class_routes_local_first_and_mid_cloud_second() -> None:
    cfg = _config_with_local_enabled(True)
    chain = resolve_chain(load_routing(cfg), scan_handler.SCAN_CLASS)

    assert [tier.name for tier in chain] == ["kata-m", "mid"]
    assert [tier.engine for tier in chain] == ["local", "cloud"]
    assert _build(cfg).target_of(scan_handler.SCAN_CLASS) == "local"


def test_output_posts_usage_row_per_call_with_no_reported_tokens() -> None:
    local = FakeProvider(name="local", script=[_reply(BLOCKS)])
    client = FakeClient()

    scan_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.usages == [
        (12, [{"model": "", "calls": 1, "input_tokens": 0, "output_tokens": 0}])
    ]


def test_success_posts_blocks_with_engine_and_sends_scan_prompt() -> None:
    local = FakeProvider(name="local", script=[_reply(BLOCKS)])
    client = FakeClient()

    scan_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.outputs == [(12, {"blocks": BLOCKS, **OUTPUT_META})]
    assert client.failed == []
    assert local.calls == [(scan_handler.SCAN_SYSTEM_PROMPT, PAYLOAD)]


def _same_as_reply(suffix: str) -> str:
    return (
        "BLOCK: 1\nCONCEPT: Three-way handshake | Three-way handshake | "
        f"Connection setup in three steps.{suffix}"
    )


def test_concept_without_same_as_still_parses() -> None:
    blocks, _ = scan_handler.parse_extraction_counted(_same_as_reply(""))

    assert blocks[0]["concepts"][0]["name"] == "Three-way handshake"
    assert "same_as" not in blocks[0]["concepts"][0]


def test_same_as_without_confidence_is_dropped_and_concept_stays() -> None:
    blocks, _ = scan_handler.parse_extraction_counted(
        _same_as_reply(" | same_as: Three-way handshake")
    )

    concept = blocks[0]["concepts"][0]
    assert "same_as" not in concept
    assert concept["name"] == "Three-way handshake"


@pytest.mark.parametrize(
    "confidence", ["0", "0.5", "1", "1.0"], ids=["zero", "half", "one-int", "one"]
)
def test_same_as_with_confidence_in_range_parses(confidence: str) -> None:
    reply = _same_as_reply(f" | same_as: Three-way handshake | confidence: {confidence}")

    blocks, _ = scan_handler.parse_extraction_counted(reply)

    same_as = {"name": "Three-way handshake", "confidence": float(confidence)}
    assert blocks[0]["concepts"][0]["same_as"] == same_as


@pytest.mark.parametrize(
    "suffix",
    [
        pytest.param(" | same_as: ", id="name-empty"),
        pytest.param(" | same_as: " + "x" * 201 + " | confidence: 0.9", id="name-over-200"),
        pytest.param(" | same_as: Three-way handshake | confidence: high", id="confidence-text"),
        pytest.param(" | same_as: Three-way handshake | confidence: nan", id="confidence-nan"),
        pytest.param(" | same_as: Three-way handshake | confidence: inf", id="confidence-inf"),
        pytest.param(
            " | same_as: Three-way handshake | confidence: 1.5", id="confidence-above-one"
        ),
        pytest.param(
            " | same_as: Three-way handshake | confidence: -0.1", id="confidence-below-zero"
        ),
        pytest.param(" | confidence: 0.9", id="confidence-without-name"),
    ],
)
def test_bad_same_as_is_dropped_and_concept_still_parses(suffix: str) -> None:
    blocks, _ = scan_handler.parse_extraction_counted(_same_as_reply(suffix))

    concept = blocks[0]["concepts"][0]
    assert "same_as" not in concept
    assert concept["name"] == "Three-way handshake"


def test_concept_before_any_block_is_dropped_and_counted(caplog: pytest.LogCaptureFixture) -> None:
    reply = "CONCEPT: a | b | c\nBLOCK: 1\nCONCEPT: x | y | z"

    with caplog.at_level("WARNING"):
        blocks, _ = scan_handler.parse_extraction_counted(reply)

    assert blocks == [
        {
            "id": 1,
            "concepts": [{"word": "x", "name": "y", "definition": "z", "candidates": []}],
            "rows": [],
        }
    ]
    assert "1 line(s) dropped" in caplog.text


@pytest.mark.parametrize(
    ("body", "definition"),
    [
        pytest.param(
            "OR | Logical OR | a || b is true when a or b is true",
            "a || b is true when a or b is true",
            id="double-pipe-kept",
        ),
        pytest.param(
            "pipe | Shell pipe | The | operator joins commands.",
            "The | operator joins commands.",
            id="spaced-pipe-joined-back",
        ),
        pytest.param(
            "pipe | Shell pipe | The | operator | candidate: Unix pipe",
            "The | operator",
            id="spaced-pipe-before-candidate",
        ),
    ],
)
def test_pipe_inside_definition_keeps_the_whole_definition(body: str, definition: str) -> None:
    blocks, _ = scan_handler.parse_extraction_counted(f"BLOCK: 1\nCONCEPT: {body}")

    assert blocks[0]["concepts"][0]["definition"] == definition


@pytest.mark.parametrize(
    "body",
    [
        pytest.param("word |  | definition", id="name-empty"),
        pytest.param("word | name |  | candidate: x", id="definition-empty"),
    ],
)
def test_concept_with_an_empty_field_is_dropped_and_counted(
    body: str, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level("WARNING"), pytest.raises(TypeError):
        scan_handler.parse_extraction_counted(f"BLOCK: 1\nCONCEPT: {body}")

    assert "1 line(s) dropped" in caplog.text


def test_concept_line_with_two_fields_raises_type_error() -> None:
    with pytest.raises(TypeError):
        scan_handler.parse_extraction_counted("BLOCK: 1\nCONCEPT: word | name")


def test_block_without_concept_line_returns_empty_concepts() -> None:
    blocks, _ = scan_handler.parse_extraction_counted("BLOCK: 1")

    assert blocks == [{"id": 1, "concepts": [], "rows": []}]


def test_non_integer_block_id_drops_its_concepts() -> None:
    with pytest.raises(TypeError):
        scan_handler.parse_extraction_counted("BLOCK: 1\nBLOCK: one\nCONCEPT: a | b | c")


def test_repeated_block_line_adds_to_the_same_block() -> None:
    reply = "BLOCK: 1\nCONCEPT: a | b | c\nBLOCK: 2\nBLOCK: 1\nCONCEPT: d | e | f"

    blocks, _ = scan_handler.parse_extraction_counted(reply)

    assert [block["id"] for block in blocks] == [1, 2]
    assert [concept["word"] for concept in blocks[0]["concepts"]] == ["a", "d"]
    assert blocks[1]["concepts"] == []


@pytest.mark.parametrize(
    "reply",
    [
        "CONCEPT: a | b | c",
        "BLOCK: one",
        "no line at all",
    ],
)
def test_no_valid_block_line_raises_type_error(reply: str) -> None:
    with pytest.raises(TypeError):
        scan_handler.parse_extraction_counted(reply)


def test_scan_prompt_states_the_short_concept_name_rule() -> None:
    assert (
        "A concept name is a short noun phrase of at most 4 words, "
        "never a sentence or a definition."
    ) in scan_handler.SCAN_SYSTEM_PROMPT


def test_scan_prompt_keeps_the_recall_rules_and_the_privacy_sentence() -> None:
    prompt = scan_handler.SCAN_SYSTEM_PROMPT
    assert "A block with no concept gets only its BLOCK line." not in prompt
    assert ("A block with no concept still gets its CONTEXT, MENTIONED and EDGE lines.") in prompt
    assert "Write a CONCEPT line for every concept" not in prompt
    assert (
        "A concept is a named idea, method, thing or process that the block teaches and that a learner "
        "would study by name; a property, term or detail of a concept is not its own concept, "
        "write it as a POINT."
    ) in prompt
    assert (
        "Write a CONTEXT line for every such fact in the block, also when it belongs to no concept, "
        "and keep the words of the block."
    ) in prompt
    assert (
        "A CONTEXT line that belongs to no concept comes right after its BLOCK line, "
        "before the first CONCEPT line of that block."
    ) in prompt
    assert (
        "Scope public only for general knowledge; otherwise scope private, or omit the scope."
    ) in prompt


def test_scan_prompt_fits_the_relay_byte_cap_and_copies_no_fixture_text() -> None:
    prompt = scan_handler.SCAN_SYSTEM_PROMPT
    assert len(prompt.encode()) <= RELAY_PROMPT_MAX_BYTES
    fixtures = Path(__file__).resolve().parents[1] / "fixtures" / "scan_pages"
    prompt_words = re.findall(r"[a-z0-9]+", prompt.lower())
    prompt_runs = {tuple(prompt_words[i : i + 6]) for i in range(len(prompt_words) - 5)}
    for folder in sorted(p for p in fixtures.iterdir() if p.is_dir()):
        assert folder.name not in prompt.lower()
        for concept in json.loads((folder / "truth.json").read_text())["concepts"]:
            assert not re.search(rf"\b{re.escape(concept)}\b", prompt, re.IGNORECASE), concept
        page_words = re.findall(r"[a-z0-9]+", (folder / "page.md").read_text().lower())
        for i in range(len(page_words) - 5):
            assert tuple(page_words[i : i + 6]) not in prompt_runs, folder.name


def test_alias_reply_keeps_word_and_canonical_name_apart() -> None:
    alias = [
        {
            "id": 1,
            "concepts": [
                _concept(word="SYN-ACK", name="Three-way handshake"),
            ],
            "rows": [],
        }
    ]
    local = FakeProvider(name="local", script=[_reply(alias)])
    client = FakeClient()

    scan_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.outputs == [(12, {"blocks": alias, **OUTPUT_META})]
    concept = client.outputs[0][1]["blocks"][0]["concepts"][0]
    assert concept["word"] == "SYN-ACK"
    assert concept["name"] == "Three-way handshake"


def test_candidates_reply_keeps_candidate_names() -> None:
    ambiguous = [
        {
            "id": 1,
            "concepts": [
                _concept(
                    word="Bridge",
                    name="Network bridge",
                    candidates=["Network bridge", "Bridge pattern"],
                ),
            ],
            "rows": [],
        }
    ]
    local = FakeProvider(name="local", script=[_reply(ambiguous)])
    client = FakeClient()

    scan_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.outputs == [(12, {"blocks": ambiguous, **OUTPUT_META})]
    assert client.failed == []


def test_block_without_concepts_posts_an_empty_concept_list() -> None:
    local = FakeProvider(name="local", script=[_reply([{"id": 1, "concepts": [], "rows": []}])])
    client = FakeClient()

    scan_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.outputs == [
        (12, {"blocks": [{"id": 1, "concepts": [], "rows": []}], **OUTPUT_META})
    ]


@pytest.mark.parametrize(
    "reply",
    [
        _reply(BLOCKS),
        f"```json\n{_reply(BLOCKS)}\n```",
        f"```\n{_reply(BLOCKS)}\n```",
    ],
)
def test_fenced_or_plain_reply_posts_blocks(reply: str) -> None:
    local = FakeProvider(name="local", script=[reply])
    client = FakeClient()

    scan_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.outputs == [(12, {"blocks": BLOCKS, **OUTPUT_META})]
    assert client.failed == []


@pytest.mark.parametrize(
    "reply",
    [
        "not json",
        "",
        "BLOCK: one",
        "CONCEPT: Three-way handshake | Three-way handshake | Connection setup.",
    ],
)
def test_bad_shape_fails_job(reply: str) -> None:
    local = FakeProvider(name="local", script=[reply])
    client = FakeClient()

    scan_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.failed == [12]
    assert client.outputs == []


def test_model_error_fails_job_and_posts_no_output() -> None:
    local = FakeProvider(name="local", script=[ProviderError("model down")])
    client = FakeClient()

    scan_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.failed == [12]
    assert client.outputs == []


def test_ledger_error_propagates_to_run_forever() -> None:
    client = FakeClient()

    with pytest.raises(CoreError):
        scan_handler.handle(_job(), cast(Router, CoreErrorRouter()), cast(CoreClient, client))

    assert client.failed == []
    assert client.outputs == []


@pytest.fixture(autouse=True)
def example_config(monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = load_config(EXAMPLE_PATH, env={})
    monkeypatch.setattr(scan_handler, "worker_config", lambda: cfg)
    monkeypatch.setattr(model_retry, "worker_config", lambda: cfg)


GOLDEN_REPLY = "\n".join(
    [
        "BLOCK: 1",
        "CONCEPT: SYN-ACK | Three-way handshake | Connection setup in three steps. "
        "| candidate: Bridge pattern | same_as: Three-way handshake | confidence: 0.9",
        "BLOCK: 2",
        "CONCEPT: Bridge | Network bridge | Joins two network segments. "
        "| candidate: Network bridge | candidate: Bridge pattern",
        "BLOCK: 3",
    ]
)
GOLDEN_OUTPUT = (
    '{"bad_lines": 0, "blocks": [{"concepts": [{"candidates": ["Bridge pattern"], '
    '"definition": "Connection setup in three steps.", "name": "Three-way handshake", '
    '"same_as": {"confidence": 0.9, "name": "Three-way handshake"}, "word": "SYN-ACK"}], "id": 1, "rows": []}, '
    '{"concepts": [{"candidates": ["Network bridge", "Bridge pattern"], '
    '"definition": "Joins two network segments.", "name": "Network bridge", "word": "Bridge"}], "id": 2, "rows": []}, '
    '{"concepts": [], "id": 3, "rows": []}], "engine": "local", "prompt_version": "scan-extract-3"}'
)


def test_golden_good_reply_posts_the_expected_serialised_output() -> None:
    local = FakeProvider(name="local", script=[GOLDEN_REPLY])
    client = FakeClient()

    scan_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.failed == []
    _, output = client.outputs[0]
    assert json.dumps(output, sort_keys=True) == GOLDEN_OUTPUT


def test_golden_partial_reply_drops_the_bad_concept_line_and_keeps_the_rest(
    caplog: pytest.LogCaptureFixture,
) -> None:
    reply = GOLDEN_REPLY.replace("BLOCK: 3", "CONCEPT: only | two\nBLOCK: 3")
    local = FakeProvider(name="local", script=[reply])
    client = FakeClient()

    with caplog.at_level("WARNING"):
        scan_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.failed == []
    _, output = client.outputs[0]
    assert output == {**json.loads(GOLDEN_OUTPUT), "bad_lines": 1}
    assert "1 line(s) dropped" in caplog.text


def test_bad_concept_line_is_counted_and_good_one_is_posted_in_one_call() -> None:
    reply = "BLOCK: 1\nCONCEPT: only | two\n" + _concept_line(_concept())
    local = FakeProvider(name="local", script=[reply])
    client = FakeClient()

    scan_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.failed == []
    assert len(local.calls) == 1
    _, output = client.outputs[0]
    assert output["bad_lines"] == 1
    assert [concept["name"] for concept in output["blocks"][0]["concepts"]] == [
        "Three-way handshake"
    ]


def test_golden_garbled_reply_fails_the_job() -> None:
    local = FakeProvider(name="local", script=["BLOCK one\nCONCEPT: a | b | c"] * 2)
    client = FakeClient()

    scan_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert client.outputs == []
    assert client.failed == [12]


def test_garbage_first_reply_then_valid_retries_with_hint() -> None:
    local = FakeProvider(name="local", script=["not json", _reply(BLOCKS)])
    client = FakeClient()

    scan_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    # The retry after a bad local reply goes to the cloud, so the output names the cloud engine.
    assert client.outputs == [
        (
            12,
            {
                "blocks": BLOCKS,
                "engine": "cloud",
                "bad_lines": 0,
                "prompt_version": "scan-extract-3",
            },
        )
    ]
    assert client.failed == []
    assert model_retry.LINE_RETRY_HINT in local.calls[1][0]


def test_all_garbage_replies_fail_with_parse_error_and_no_block_text() -> None:
    payload = _payload([{"id": 1, "text": "SECRETWORD in the page"}])
    local = FakeProvider(name="local", script=["SECRETWORD not json", "SECRETWORD still bad"])
    client = FakeClient()

    scan_handler.handle(
        Job(id=12, payload=payload, kind=scan_handler.KIND),
        fake_router({"local": local}),
        cast(CoreClient, client),
    )

    assert len(local.calls) == 2
    assert client.outputs == []
    job_id, error, detail = client.fail_calls[0]
    assert (job_id, error) == (12, "parse_error")
    assert detail is not None
    assert [(entry["provider"], entry["outcome"]) for entry in detail] == [
        ("worker", "parse_error")
    ]
    assert "SECRETWORD" not in repr(client.fail_calls)


def test_two_block_job_with_invalid_first_attempt_answers_both_blocks() -> None:
    blocks = [{"id": 1, "text": "first"}, {"id": 2, "text": "second"}]
    local = FakeProvider(
        name="local",
        script=[
            "not json",
            _reply([{"id": 1, "concepts": [], "rows": []}]),
            _reply([{"id": 2, "concepts": [], "rows": []}]),
        ],
    )
    client = FakeClient()

    scan_handler.handle(
        Job(id=12, payload=_payload(blocks), kind=scan_handler.KIND),
        fake_router({"local": local}),
        cast(CoreClient, client),
    )

    assert len(local.calls) == 3
    assert local.calls[1][1] != local.calls[0][1]
    merged = [{"id": 1, "concepts": [], "rows": []}, {"id": 2, "concepts": [], "rows": []}]
    assert client.outputs == [(12, {"blocks": merged, **OUTPUT_META})]
    assert client.failed == []


def test_blocks_come_back_in_input_order_after_three_shrinks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Three attempts: the shrinks cut [1,2,3,4] to [1,2] then [1]; the rest request holds 3,4,2.
    cfg = load_config(EXAMPLE_PATH, env={})
    worker = {**cfg.sections["worker"], "model_attempts": 3}
    monkeypatch.setattr(
        model_retry, "worker_config", lambda: Config(sections={**cfg.sections, "worker": worker})
    )
    blocks = _blocks(4, 10)
    local = FakeProvider(
        name="local",
        script=[
            "not json",
            "not json",
            _reply([{"id": 1, "concepts": [], "rows": []}]),
            _reply(
                [
                    {"id": 3, "concepts": [], "rows": []},
                    {"id": 4, "concepts": [], "rows": []},
                    {"id": 2, "concepts": [], "rows": []},
                ]
            ),
        ],
    )
    client = FakeClient()

    scan_handler.handle(
        Job(id=12, payload=_payload(blocks), kind=scan_handler.KIND),
        fake_router({"local": local}),
        cast(CoreClient, client),
    )

    expected = [{"id": block_id, "concepts": [], "rows": []} for block_id in (1, 2, 3, 4)]
    assert client.outputs == [(12, {"blocks": expected, **OUTPUT_META})]
    assert client.failed == []


def test_bad_line_in_rest_reply_after_shrink_is_summed_into_bad_lines(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Same shrinks as the three-shrink test: the rest request holds 3,4,2 and its reply has one bad line.
    # Each reply with a bad line counts 1, so the job posts 2: the first reply's line and the rest reply's.
    cfg = load_config(EXAMPLE_PATH, env={})
    worker = {**cfg.sections["worker"], "model_attempts": 3}
    monkeypatch.setattr(
        model_retry, "worker_config", lambda: Config(sections={**cfg.sections, "worker": worker})
    )
    blocks = _blocks(4, 10)
    bad = "\nCONCEPT: only | two"
    local = FakeProvider(
        name="local",
        script=[
            "not json",
            "not json",
            _reply([{"id": 1, "concepts": [_concept()]}]) + bad,
            _reply(
                [
                    {"id": 3, "concepts": [_concept()], "rows": []},
                    {"id": 4, "concepts": [_concept()], "rows": []},
                    {"id": 2, "concepts": [_concept()], "rows": []},
                ]
            )
            + bad,
        ],
    )
    client = FakeClient()

    scan_handler.handle(
        Job(id=12, payload=_payload(blocks), kind=scan_handler.KIND),
        fake_router({"local": local}),
        cast(CoreClient, client),
    )

    assert client.failed == []
    assert len(local.calls) == 4
    _, output = client.outputs[0]
    assert [block["id"] for block in output["blocks"]] == [1, 2, 3, 4]
    assert output["bad_lines"] == 2


def _cap_relay_chunks(monkeypatch: pytest.MonkeyPatch, cap: int) -> None:
    cfg = load_config(EXAMPLE_PATH, env={})
    relay = {**cfg.sections["relay"], "max_chunk_bytes": cap}
    capped = Config(sections={**cfg.sections, "relay": relay})
    monkeypatch.setattr(scan_handler, "worker_config", lambda: capped)


@dataclass
class EchoProvider(FakeProvider):
    """Answers each request with one empty concept list per block; the block `bad_block` makes it unreadable."""

    bad_block: int | None = None

    def complete(self, system: str, user: str) -> str:
        self.calls.append((system, user))
        blocks = json.loads(user)["blocks"]
        if any(block["id"] == self.bad_block for block in blocks):
            return "not json"
        return _reply([{"id": block["id"], "concepts": [], "rows": []} for block in blocks])


class BadLineEcho(EchoProvider):
    """Answers each request with one good concept per block and one bad CONCEPT line."""

    def complete(self, system: str, user: str) -> str:
        self.calls.append((system, user))
        blocks = json.loads(user)["blocks"]
        reply = _reply([{"id": block["id"], "concepts": [_concept()]} for block in blocks])
        return reply + "\nCONCEPT: only | two"


def test_bad_lines_are_summed_over_every_request_of_the_job(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _cap_relay_chunks(monkeypatch, 4096)
    local = BadLineEcho(name="local")
    client = FakeClient()

    scan_handler.handle(
        Job(id=12, payload=_payload(_blocks(6, 500)), kind=scan_handler.KIND),
        fake_router({"local": local}),
        cast(CoreClient, client),
    )

    assert len(local.calls) > 1
    _, output = client.outputs[0]
    assert output["bad_lines"] == len(local.calls)


def _payload(blocks: list[dict[str, Any]]) -> str:
    return json.dumps(
        {"area": "networking", "topic": "TCP", "blocks": blocks, "known": ["Three-way handshake"]}
    )


def _blocks(count: int, size: int) -> list[dict[str, Any]]:
    return [{"id": block_id, "text": "x" * size} for block_id in range(1, count + 1)]


def test_long_payload_splits_into_requests_under_the_cap(monkeypatch: pytest.MonkeyPatch) -> None:
    cap = 4096
    _cap_relay_chunks(monkeypatch, cap)
    blocks = _blocks(6, 500)
    local = EchoProvider(name="local")
    client = FakeClient()

    scan_handler.handle(
        Job(id=12, payload=_payload(blocks), kind=scan_handler.KIND),
        fake_router({"local": local}),
        cast(CoreClient, client),
    )

    assert len(local.calls) > 1
    assert all(request_bytes(system, user) <= cap for system, user in local.calls)
    merged = [{"id": block["id"], "concepts": [], "rows": []} for block in blocks]
    assert client.outputs == [(12, {"blocks": merged, **OUTPUT_META})]
    assert client.failed == []


def test_short_payload_is_one_request(monkeypatch: pytest.MonkeyPatch) -> None:
    _cap_relay_chunks(monkeypatch, 4096)
    local = EchoProvider(name="local")
    client = FakeClient()

    scan_handler.handle(_job(), fake_router({"local": local}), cast(CoreClient, client))

    assert local.calls == [(scan_handler.SCAN_SYSTEM_PROMPT, PAYLOAD)]
    assert client.outputs == [
        (12, {"blocks": [{"id": 1, "concepts": [], "rows": []}], **OUTPUT_META})
    ]


def test_one_failed_request_fails_the_whole_job(monkeypatch: pytest.MonkeyPatch) -> None:
    _cap_relay_chunks(monkeypatch, 4096)
    local = EchoProvider(name="local", bad_block=6)
    client = FakeClient()

    scan_handler.handle(
        Job(id=12, payload=_payload(_blocks(6, 500)), kind=scan_handler.KIND),
        fake_router({"local": local}),
        cast(CoreClient, client),
    )

    assert len(local.calls) > 1
    assert client.failed == [12]
    assert client.outputs == []


def test_block_longer_than_the_cap_fails_job_without_a_request(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _cap_relay_chunks(monkeypatch, 4096)
    local = EchoProvider(name="local")
    client = FakeClient()

    scan_handler.handle(
        Job(id=12, payload=_payload([{"id": 1, "text": "y" * 5000}]), kind=scan_handler.KIND),
        fake_router({"local": local}),
        cast(CoreClient, client),
    )

    assert local.calls == []
    assert client.failed == [12]
    assert client.outputs == []


def _request_block_ids(local: EchoProvider) -> list[list[int]]:
    return [[block["id"] for block in json.loads(user)["blocks"]] for _, user in local.calls]


def test_many_small_blocks_pack_greedily_under_the_cap(monkeypatch: pytest.MonkeyPatch) -> None:
    cap = request_bytes(scan_handler.SCAN_SYSTEM_PROMPT, _payload([])) + 400
    _cap_relay_chunks(monkeypatch, cap)
    blocks = [{"id": block_id, "text": "z" * (block_id % 23)} for block_id in range(1, 241)]
    by_id = {block["id"]: block for block in blocks}
    local = EchoProvider(name="local")
    client = FakeClient()

    scan_handler.handle(
        Job(id=12, payload=_payload(blocks), kind=scan_handler.KIND),
        fake_router({"local": local}),
        cast(CoreClient, client),
    )

    groups = _request_block_ids(local)
    assert len(groups) > 10
    assert all(request_bytes(system, user) <= cap for system, user in local.calls)
    assert [block_id for group in groups for block_id in group] == list(by_id)
    for group, following in zip(groups, groups[1:]):
        grown = _payload([by_id[block_id] for block_id in [*group, following[0]]])
        assert request_bytes(scan_handler.SCAN_SYSTEM_PROMPT, grown) > cap
    merged = [{"id": block["id"], "concepts": [], "rows": []} for block in blocks]
    assert client.outputs == [(12, {"blocks": merged, **OUTPUT_META})]


def test_block_that_exactly_fills_the_cap_stays_in_its_group(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first = {"id": 1, "text": "a" * 20}
    second = {"id": 2, "text": "b" * 20}
    third = {"id": 3, "text": "c"}
    cap = request_bytes(scan_handler.SCAN_SYSTEM_PROMPT, _payload([first, second]))
    assert request_bytes(scan_handler.SCAN_SYSTEM_PROMPT, _payload([first, second, third])) > cap
    _cap_relay_chunks(monkeypatch, cap)
    local = EchoProvider(name="local")
    client = FakeClient()

    scan_handler.handle(
        Job(id=12, payload=_payload([first, second, third]), kind=scan_handler.KIND),
        fake_router({"local": local}),
        cast(CoreClient, client),
    )

    assert _request_block_ids(local) == [[1, 2], [3]]
    assert all(request_bytes(system, user) <= cap for system, user in local.calls)
    merged = [{"id": block_id, "concepts": [], "rows": []} for block_id in (1, 2, 3)]
    assert client.outputs == [(12, {"blocks": merged, **OUTPUT_META})]


def test_group_one_byte_over_the_cap_is_split(monkeypatch: pytest.MonkeyPatch) -> None:
    blocks = [{"id": 1, "text": "a" * 20}, {"id": 2, "text": "b" * 20}, {"id": 3, "text": "c"}]
    cap = request_bytes(scan_handler.SCAN_SYSTEM_PROMPT, _payload(blocks)) - 1
    _cap_relay_chunks(monkeypatch, cap)
    local = EchoProvider(name="local")
    client = FakeClient()

    scan_handler.handle(
        Job(id=12, payload=_payload(blocks), kind=scan_handler.KIND),
        fake_router({"local": local}),
        cast(CoreClient, client),
    )

    assert _request_block_ids(local) == [[1, 2], [3]]
    assert all(request_bytes(system, user) <= cap for system, user in local.calls)
    merged = [{"id": block_id, "concepts": [], "rows": []} for block_id in (1, 2, 3)]
    assert client.outputs == [(12, {"blocks": merged, **OUTPUT_META})]


POINT_LINE = "POINT: What is it? | Its answer | quote text | core"
POINT_ROW = {
    "kind": "point",
    "concept": "A",
    "question": "What is it?",
    "answer": "Its answer",
    "quote": "quote text",
    "level": "core",
    "type": "recall",
    "claim_source": None,
    "scope": "private",
}


def test_point_after_dropped_concept_is_bad_and_never_attaches_to_an_earlier_concept() -> None:
    reply = f"BLOCK: 1\nCONCEPT: a | A | def\nBLOCK: 2\nCONCEPT: | | \n{POINT_LINE}"

    blocks, dropped = scan_handler.parse_extraction_counted(reply)

    assert blocks[1]["rows"] == []
    assert dropped == 2


def test_point_after_dropped_concept_in_the_same_block_is_bad_and_never_attaches() -> None:
    reply = f"BLOCK: 1\nCONCEPT: a | A | def\nCONCEPT: | | \n{POINT_LINE}"

    blocks, dropped = scan_handler.parse_extraction_counted(reply)

    assert [concept["name"] for concept in blocks[0]["concepts"]] == ["A"]
    assert blocks[0]["rows"] == []
    assert dropped == 2


def test_point_first_in_block_is_bad_and_counted() -> None:
    reply = f"BLOCK: 1\nCONCEPT: a | A | def\nBLOCK: 2\n{POINT_LINE}"

    blocks, dropped = scan_handler.parse_extraction_counted(reply)

    assert blocks[1]["rows"] == []
    assert dropped == 1


def test_bad_row_line_is_counted_and_concepts_stay_without_retry() -> None:
    reply = "BLOCK: 1\nCONCEPT: a | A | def\nPOINT: only two | fields\nMENTIONED: Code review"

    blocks, dropped = scan_handler.parse_extraction_counted(reply)

    assert [concept["name"] for concept in blocks[0]["concepts"]] == ["A"]
    assert blocks[0]["rows"] == [{"kind": "mentioned", "name": "Code review"}]
    assert dropped == 1


def test_point_row_takes_the_concept_name_and_context_has_no_topic() -> None:
    reply = f"BLOCK: 1\nCONCEPT: a | A | def\n{POINT_LINE}\nCONTEXT: Used since 1990"

    blocks, dropped = scan_handler.parse_extraction_counted(reply)

    assert blocks[0]["rows"] == [
        POINT_ROW,
        {
            "kind": "context",
            "text": "Used since 1990",
            "concept": "A",
            "topic": None,
            "scope": "private",
        },
    ]
    assert dropped == 0


def test_edge_row_keeps_its_relation_and_alias_is_mapped() -> None:
    reply = "BLOCK: 1\nCONCEPT: a | A | def\nEDGE: A | related to | B"

    blocks, _ = scan_handler.parse_extraction_counted(reply)

    assert blocks[0]["rows"] == [{"kind": "edge", "from": "A", "relation": "related", "to": "B"}]


def test_scan_prompt_states_the_row_line_rules() -> None:
    prompt = scan_handler.SCAN_SYSTEM_PROMPT
    assert "POINT: <question> | <answer> | <quote> | <core or detail>" in prompt
    assert "CONTEXT: <text>" in prompt
    assert "MENTIONED: <name>" in prompt
    assert "EDGE: <from> | <part of, requires, example of or related> | <to>" in prompt
    assert "TOPIC" not in prompt
    assert scan_handler.PROMPT_VERSION == "scan-extract-3"


class RowsEcho(EchoProvider):
    """Answers each request with one concept and one POINT row per block."""

    def complete(self, system: str, user: str) -> str:
        self.calls.append((system, user))
        lines: list[str] = []
        for block in json.loads(user)["blocks"]:
            lines.append(f"BLOCK: {block['id']}")
            lines.append("CONCEPT: a | A | def")
            lines.append(POINT_LINE)
        return "\n".join(lines)


def _row_concept() -> dict[str, Any]:
    return _concept(word="a", name="A", definition="def")


def test_rows_survive_split_payloads(monkeypatch: pytest.MonkeyPatch) -> None:
    _cap_relay_chunks(monkeypatch, 4096)
    blocks = _blocks(6, 500)
    local = RowsEcho(name="local")
    client = FakeClient()

    scan_handler.handle(
        Job(id=12, payload=_payload(blocks), kind=scan_handler.KIND),
        fake_router({"local": local}),
        cast(CoreClient, client),
    )

    assert len(local.calls) > 1
    merged = [
        {"id": block["id"], "concepts": [_row_concept()], "rows": [POINT_ROW]} for block in blocks
    ]
    assert client.outputs == [(12, {"blocks": merged, **OUTPUT_META})]
    assert client.failed == []


def test_rows_survive_shrink_retry_and_a_repeated_block_id(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Same shrinks as test_blocks_come_back_in_input_order_after_three_shrinks: the rest request holds
    # 3,4,2 and repeats BLOCK 3, so block 3 keeps the rows of both of its BLOCK lines.
    cfg = load_config(EXAMPLE_PATH, env={})
    worker = {**cfg.sections["worker"], "model_attempts": 3}
    monkeypatch.setattr(
        model_retry, "worker_config", lambda: Config(sections={**cfg.sections, "worker": worker})
    )

    def reply(block_ids: list[int], extra: str = "") -> str:
        lines: list[str] = []
        for block_id in block_ids:
            lines.append(f"BLOCK: {block_id}")
            lines.append("CONCEPT: a | A | def")
            lines.append(POINT_LINE)
        return "\n".join(lines) + extra

    rest = reply([3, 4, 2], extra="\nBLOCK: 3\nMENTIONED: Code review")
    local = FakeProvider(name="local", script=["not json", "not json", reply([1]), rest])
    client = FakeClient()

    scan_handler.handle(
        Job(id=12, payload=_payload(_blocks(4, 10)), kind=scan_handler.KIND),
        fake_router({"local": local}),
        cast(CoreClient, client),
    )

    mentioned = {"kind": "mentioned", "name": "Code review"}
    expected = [
        {"id": 1, "concepts": [_row_concept()], "rows": [POINT_ROW]},
        {"id": 2, "concepts": [_row_concept()], "rows": [POINT_ROW]},
        {"id": 3, "concepts": [_row_concept()], "rows": [POINT_ROW, mentioned]},
        {"id": 4, "concepts": [_row_concept()], "rows": [POINT_ROW]},
    ]
    assert client.outputs == [(12, {"blocks": expected, **OUTPUT_META})]
    assert client.failed == []
