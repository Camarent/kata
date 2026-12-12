from __future__ import annotations

from pathlib import Path

from tests.browser import proto_seed

BROWSER_DIR = Path(__file__).resolve().parents[1] / "browser"
SHOT_FILES = ("test_shots_panel_learn.py", "test_shots_panel_scan.py")
# Names that the shot files had before the prototype data: none may come back.
RETIRED_NAMES = ("Algebra", '"Alpha"', "Vectors")


def test_shot_files_use_no_retired_names() -> None:
    for file_name in SHOT_FILES:
        text = (BROWSER_DIR / file_name).read_text(encoding="utf-8")
        for name in RETIRED_NAMES:
            assert name not in text, f"{file_name} still has {name}; take the name from proto_seed"


def test_proto_seed_holds_the_prototype_names() -> None:
    assert proto_seed.CONCEPT_BY_ID["seq"].label == "Sequence number"
    assert proto_seed.COURSE_TITLE == "TCP essentials"
    assert proto_seed.TRACK_NAME == "Network+ exam"
