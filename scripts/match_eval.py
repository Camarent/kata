"""Score the real embedder and the cloud match judge on the labelled pair fixture (owner run).

Not run by the tests: it calls the cloud judge once per pair and loads the configured embedder.
Usage: .venv/bin/python scripts/match_eval.py [--fixture PATH] [--config PATH] [--k K]
Prints precision and recall per answer kind, the count of bad replies, embedder recall at k, and the
embedder candidate list (the k nearest second sides) for each related pair it missed.
"""

from __future__ import annotations

import argparse
from collections.abc import Sequence
from pathlib import Path

from kata_core.config import load_config
from kata_core.graph.match_eval import (
    ANSWER_KINDS,
    JudgeFn,
    Side,
    embedder_candidates,
    load_pairs,
    score_judge,
)
from kata_core.retrieval.embedder import load_match_embedder
from kata_worker.core_client import CoreClient
from kata_worker.match_lines import LABELS, parse_match
from kata_worker.match_prompt import MATCH_SYSTEM_PROMPT, MatchSide, build_candidates_prompt
from kata_worker.providers.client import CLOUD_TARGET, ClientProvider

DEFAULT_FIXTURE = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "match_pairs.jsonl"
DEFAULT_K = 5


def _match_side(side: Side) -> MatchSide:
    return MatchSide(name=side.name, description=side.description, quote=side.quote)


def _cloud_judge(provider: ClientProvider) -> JudgeFn:
    """Judge a pair with the cloud target; None when the reply has no answer line."""

    def judge(first: Side, second: Side) -> str | None:
        reply = provider.complete(
            MATCH_SYSTEM_PROMPT,
            build_candidates_prompt(_match_side(first), [_match_side(second)]),
        )
        answer = parse_match(reply)["answers"].get(1)
        return answer.label if answer else None

    return judge


def _parse_args(argv: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Score the real embedder and the cloud match judge."
    )
    parser.add_argument("--fixture", type=Path, default=DEFAULT_FIXTURE)
    parser.add_argument("--config", type=Path, default=None)
    parser.add_argument("--k", type=int, default=DEFAULT_K)
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = _parse_args(argv)
    if set(ANSWER_KINDS) != set(LABELS):
        raise SystemExit(f"answer kinds drift: core {ANSWER_KINDS} vs worker {LABELS}")
    cfg = load_config(args.config)
    pairs = load_pairs(args.fixture)
    provider = ClientProvider(cfg, CoreClient(cfg), CLOUD_TARGET)
    report = score_judge(pairs, _cloud_judge(provider))
    for label in ANSWER_KINDS:
        score = report.per_label[label]
        print(f"{label}: precision {score.precision:.2f} recall {score.recall:.2f}")
    print(f"bad replies: {report.bad_replies}")
    embedder = load_match_embedder(cfg)
    lists = embedder_candidates(pairs, embedder, args.k)
    missed = [entry for entry in lists if entry.pair_index not in entry.ranked]
    recall = (len(lists) - len(missed)) / len(lists) if lists else 0.0
    print(f"embedder {embedder.name} recall@{args.k}: {recall:.2f}")
    for entry in missed:
        partners = ", ".join(pairs[index].second.name for index in entry.ranked)
        print(f"missed {pairs[entry.pair_index].first.name}: candidates {partners}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
