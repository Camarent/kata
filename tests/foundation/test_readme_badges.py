import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
README = ROOT / "README.md"
WORKFLOWS_DIR = ROOT / ".github" / "workflows"

# One badge per workflow file of the repo; the names match the file names.
WORKFLOW_FILES = ("ci.yml", "release-extension.yml")
REPO = "Camarent/kata"


def _badge_image(workflow: str) -> str:
    return f"https://github.com/{REPO}/actions/workflows/{workflow}/badge.svg"


def _badge_link(workflow: str) -> str:
    return f"https://github.com/{REPO}/actions/workflows/{workflow}"


def _badge_line(workflow: str) -> str:
    return f"[![{workflow}]({_badge_image(workflow)})]({_badge_link(workflow)})"


def _title_block(text: str) -> str:
    # Everything above the first section heading after the title.
    lines = text.splitlines()
    end = next((i for i, line in enumerate(lines) if line.startswith("## ")), len(lines))
    return "\n".join(lines[:end])


def test_workflow_list_matches_workflow_files() -> None:
    on_disk = sorted(p.name for p in WORKFLOWS_DIR.glob("*.yml"))
    assert sorted(WORKFLOW_FILES) == on_disk


def test_each_workflow_has_badge_with_link_under_title() -> None:
    block = _title_block(README.read_text(encoding="utf-8"))
    for workflow in WORKFLOW_FILES:
        assert _badge_line(workflow) in block, f"missing badge line for {workflow}"


def test_badge_count_equals_workflow_count() -> None:
    block = _title_block(README.read_text(encoding="utf-8"))
    assert block.count("/badge.svg)") == len(WORKFLOW_FILES)


def test_badge_images_are_on_github() -> None:
    # Every image under the title, not only the ones named badge.svg, must be a GitHub image.
    block = _title_block(README.read_text(encoding="utf-8"))
    images = re.findall(r"!\[[^\]]*\]\(([^)\s]+)\)", block)
    assert len(images) == len(WORKFLOW_FILES)
    assert all(url.startswith("https://github.com/") for url in images)
