"""No vendor model name in worker or core Python code, apart from the example config's own model values."""

from __future__ import annotations

import re
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCANNED_TREES = [ROOT / "core", ROOT / "worker" / "kata_worker"]
EXAMPLE_CONFIG = ROOT / "config" / "kata.example.toml"


def _join(*parts: str) -> str:
    # Two string parts per name, so this file never holds a name the scanner would flag.
    return "".join(parts)


VENDOR_WORDS = [
    _join("anth", "ropic"),
    _join("cl", "aude"),
    _join("hai", "ku"),
    _join("son", "net"),
    _join("o", "pus"),
    _join("qw", "en"),
    _join("gem", "ini"),
    _join("mis", "tral"),
]
GPT_FAMILY = _join("gpt", "-") + r"\d"


def _config_model_words() -> list[str]:
    tiers = tomllib.loads(EXAMPLE_CONFIG.read_text(encoding="utf-8"))["model_tiers"]
    words: list[str] = []
    for tier in tiers.values():
        words.extend(re.findall(r"[A-Za-z]+", tier["model"]))
    return words


def _vendor_pattern(words: list[str]) -> re.Pattern[str]:
    alternatives = "|".join(re.escape(word) for word in words)
    return re.compile(rf"\b(?:{alternatives})\b|\b{GPT_FAMILY}", re.IGNORECASE)


def _scan(trees: list[Path], pattern: re.Pattern[str]) -> list[str]:
    hits: list[str] = []
    for tree in trees:
        for path in sorted(tree.rglob("*.py")):
            lines = path.read_text(encoding="utf-8").splitlines()
            for lineno, line in enumerate(lines, start=1):
                for match in pattern.finditer(line):
                    hits.append(f"{path}:{lineno}: {match.group(0)}")
    return hits


def test_no_vendor_model_name_in_worker_or_core() -> None:
    pattern = _vendor_pattern(VENDOR_WORDS + _config_model_words())

    hits = _scan(SCANNED_TREES, pattern)

    assert not hits, "vendor model name in code:\n" + "\n".join(hits)


def test_scanner_reports_planted_name_and_skips_lookalikes(tmp_path: Path) -> None:
    planted = tmp_path / "planted.py"
    planted.write_text(
        f'label = "{_join("cl", "aude")}"\n'
        f'lookalike = "{_join("my", "cl", "aude")}"\n'
        f'family = "{_join("o", "pus", "cule")}"\n'
        f'version = "{_join("gpt", "-", "4")}"\n'
        f'lookalike = "{_join("my", "gpt", "-", "4")}"\n',
        encoding="utf-8",
    )
    pattern = _vendor_pattern(VENDOR_WORDS)

    hits = _scan([tmp_path], pattern)

    assert hits == [
        f"{planted}:1: {_join('cl', 'aude')}",
        f"{planted}:4: {_join('gpt', '-', '4')}",
    ]
