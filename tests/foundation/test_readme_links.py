import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
README = ROOT / "README.md"
DOCS = ROOT / "docs"

# Markdown inline link: [text](target). Image links are matched too, which is fine here.
LINK = re.compile(r"\[[^\]]*\]\(([^)\s]+)\)")
# ATX heading: one to six hashes, then the heading text.
HEADING = re.compile(r"^#{1,6}\s+(.+?)\s*$", re.MULTILINE)
FENCE = re.compile(r"^```.*?^```", re.MULTILINE | re.DOTALL)


def _strip_fences(text: str) -> str:
    """Drop fenced code blocks, where link and heading syntax is not live."""
    return FENCE.sub("", text)


def _slug(heading: str) -> str:
    """Return the GitHub-style anchor for a heading: lowercase, punctuation out, spaces to hyphens."""
    text = re.sub(r"[^\w\- ]", "", heading.strip().lower())
    return text.replace(" ", "-")


def _anchors(text: str) -> set[str]:
    """Return every anchor a markdown text defines; repeated headings get -1, -2 suffixes."""
    seen: dict[str, int] = {}
    anchors = set()
    for heading in HEADING.findall(_strip_fences(text)):
        slug = _slug(heading)
        count = seen.get(slug, 0)
        anchors.add(slug if count == 0 else f"{slug}-{count}")
        seen[slug] = count + 1
    return anchors


def _broken_links(text: str, base: Path) -> list[str]:
    """Return relative link targets in text that do not resolve under base.

    A target is broken when its file is missing, or when its #fragment matches no
    heading anchor of a markdown target file. Anchor-only links are not checked.
    """
    broken = []
    for target in LINK.findall(_strip_fences(text)):
        if target.startswith(("http://", "https://", "mailto:", "#")):
            continue
        path, _, fragment = target.partition("#")
        dest = base / path
        if not dest.exists():
            broken.append(target)
        elif fragment and dest.is_file() and dest.suffix == ".md":
            if fragment not in _anchors(dest.read_text(encoding="utf-8")):
                broken.append(target)
    return broken


def _markdown_files() -> list[Path]:
    return [README, *sorted(DOCS.rglob("*.md"))]


def test_readme_relative_links_exist():
    text = README.read_text(encoding="utf-8")
    assert _broken_links(text, ROOT) == []


def test_doc_relative_links_exist():
    broken = {}
    for doc in _markdown_files():
        found = _broken_links(doc.read_text(encoding="utf-8"), doc.parent)
        if found:
            broken[str(doc.relative_to(ROOT))] = found
    assert broken == {}


def test_mutation_missing_link_target_fails():
    text = README.read_text(encoding="utf-8")
    mutated = text + "\n[missing](docs/no-such-file.md)\n"
    assert _broken_links(mutated, ROOT) == ["docs/no-such-file.md"]


def test_anchor_only_and_external_links_are_ignored(tmp_path):
    text = "[a](#top) [b](https://example.com/x) [c](mailto:x@example.com)"
    assert _broken_links(text, tmp_path) == []


def test_anchor_suffix_resolves_against_target_headings(tmp_path):
    (tmp_path / "doc.md").write_text("# Heading\n", encoding="utf-8")
    assert _broken_links("[d](doc.md#heading)", tmp_path) == []
    assert _broken_links("[d](other.md#heading)", tmp_path) == ["other.md#heading"]


def test_missing_anchor_in_existing_target_fails(tmp_path):
    (tmp_path / "doc.md").write_text("# Heading\n", encoding="utf-8")
    assert _broken_links("[d](doc.md#no-such-heading)", tmp_path) == ["doc.md#no-such-heading"]


def test_existing_anchor_in_target_passes(tmp_path):
    (tmp_path / "doc.md").write_text("# Parallel gates\n", encoding="utf-8")
    assert _broken_links("[d](doc.md#parallel-gates)", tmp_path) == []


def test_slug_drops_punctuation_and_joins_with_hyphens():
    assert _slug("The `check-all` gate: what runs?") == "the-check-all-gate-what-runs"


def test_repeated_headings_get_numbered_anchors(tmp_path):
    (tmp_path / "doc.md").write_text("# Notes\n\n# Notes\n", encoding="utf-8")
    assert _broken_links("[a](doc.md#notes-1)", tmp_path) == []
    assert _broken_links("[b](doc.md#notes-2)", tmp_path) == ["doc.md#notes-2"]


def test_fenced_code_is_not_scanned_for_links_or_headings(tmp_path):
    (tmp_path / "doc.md").write_text("# Real\n", encoding="utf-8")
    text = "```\n[x](missing.md)\n# Fake\n```\n[y](doc.md#fake)"
    assert _broken_links(text, tmp_path) == ["doc.md#fake"]
