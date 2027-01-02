import json
import re
import tomllib
from pathlib import Path

from kata_core.config import EXAMPLE_PATH

ROOT = Path(__file__).resolve().parents[2]
README = ROOT / "README.md"
CONFIG_DOC = ROOT / "docs" / "configuration.md"
DECISIONS = ROOT / "docs" / "decisions.md"
EXTENSION_DOC = ROOT / "docs" / "modules" / "extension.md"
CORE_DOC = ROOT / "docs" / "modules" / "core.md"
ROADMAP = ROOT / "docs" / "roadmap.md"
ARCHITECTURE = ROOT / "docs" / "ARCHITECTURE.md"
WORKER_DOC = ROOT / "docs" / "modules" / "worker.md"
LINE_FORMATS_DOC = ROOT / "docs" / "model-line-formats.md"
OWNER_DECISION_10 = "## Owner decision 10: kata plans and tracks, the course site runs the lessons (F14)"
PATH_DOCS = (DECISIONS, ARCHITECTURE, CORE_DOC, WORKER_DOC, LINE_FORMATS_DOC, EXTENSION_DOC, ROADMAP)
DOJO_RULES_DOC = ROOT / "docs" / "research" / "course-path-dojo-rules.md"
TRACK_GOALS_ROUTES = ROOT / "core" / "kata_core" / "api" / "routes" / "track_goals.py"
SCHEDULING_HEADING = "## Scheduling and reminders: the roadmap replaces ruling 48"

# Names of people and hardware that must not appear in the docs.
FORBIDDEN = (
    "wife", "husband", "daughter", "son's", "mother", "father", "family",
    "RTX", "GeForce", "Radeon", "Nvidia", "AMD", "Intel", "Apple",
)

# Absolute home-directory prefixes: they expose a local user name and point outside the repo.
HOME_PATH = re.compile(r"/(?:home|root|Users)/")


def _load_toml(path: Path) -> dict:
    return tomllib.loads(path.read_text(encoding="utf-8"))


def _env_name(section: str, key: str) -> str:
    return f"KATA_{section}_{key}".upper()


def _table_rows(text: str) -> dict[str, list[str]]:
    """Map the backticked key of each table row to its cells."""
    rows = {}
    for line in text.splitlines():
        if not line.startswith("|"):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        match = re.fullmatch(r"`([a-z_]+\.[a-z0-9_-]+)`", cells[0])
        if match:
            rows[match.group(1)] = cells
    return rows


def _missing_rows(data: dict, config_text: str) -> list[str]:
    """Return every section.key whose configuration row is absent or wrong."""
    rows = _table_rows(config_text)
    missing = []
    for section, table in data.items():
        for key, value in table.items():
            name = f"{section}.{key}"
            cells = rows.get(name)
            if cells is None or len(cells) < 3:
                missing.append(name)
                continue
            default_ok = cells[1] == json.dumps(value)
            env_ok = cells[2] == f"`{_env_name(section, key)}`"
            if not (default_ok and env_ok):
                missing.append(name)
    return missing


def test_readme_links_to_configuration_doc():
    text = README.read_text(encoding="utf-8")
    assert "(docs/configuration.md)" in text
    assert _table_rows(text) == {}


# Words that belong in internal notes, not in the public README.
README_BANNED = (
    "Proxmox", "tailnet", "tailscale", "pipeline.json", "cs-qrun", "release_script",
)


def test_readme_has_no_internal_wording():
    text = README.read_text(encoding="utf-8")
    for word in README_BANNED:
        assert word.lower() not in text.lower(), f"README.md contains {word!r}"


def test_config_row_for_every_example_key():
    data = _load_toml(EXAMPLE_PATH)
    config_text = CONFIG_DOC.read_text(encoding="utf-8")
    assert _missing_rows(data, config_text) == []


def test_mutation_new_key_fails_config_check(tmp_path):
    target = tmp_path / "kata.example.toml"
    target.write_text(
        EXAMPLE_PATH.read_text(encoding="utf-8") + "\n[extra]\nnew_key = 1\n",
        encoding="utf-8",
    )
    data = _load_toml(target)
    config_text = CONFIG_DOC.read_text(encoding="utf-8")
    assert _missing_rows(data, config_text) == ["extra.new_key"]


def test_mutation_deleted_key_row_fails_config_check():
    data = _load_toml(EXAMPLE_PATH)
    config_text = CONFIG_DOC.read_text(encoding="utf-8")
    row = next(
        line for line in config_text.splitlines() if line.startswith("| `core.port`")
    )
    assert _missing_rows(data, config_text.replace(row + "\n", "")) == ["core.port"]


def test_decisions_record_initial_review_by_list_file():
    text = DECISIONS.read_text(encoding="utf-8")
    assert "## Initial review is by imported list file" in text


def test_decisions_guided_screen_out_of_milestone_0():
    text = DECISIONS.read_text(encoding="utf-8")
    assert "guided" in text.lower()
    assert "Milestone 0" in text
    assert "## Guided screen is out of Milestone 0" in text


EXAM_MODE_HEADINGS = (
    "## Exam mode: no question text stored",
    "## Exam mode: routing and cloud policy follow today's flags",
    "## Exam mode: no site rule",
    "## Exam mode: ends by button or idle timeout",
    "## Exam mode: pin dot is the only marker",
    "## Exam mode: owner picks topics by hand",
    "## Exam mode: weak points are proposed, then confirmed",
    "## Exam mode: analysis lane",
    "## Exam mode: task class exam_analyse is local first, cloud last",
    "## Exam mode: settings in section exam_mode",
    "## Exam mode: tables",
    "## Exam mode: outcome without answer key",
    "## Exam mode: lazy idle end",
    "## Exam mode: mode flag and gate",
    "## Exam mode: capture and extension queue",
    "## Exam mode: proposals",
    "## Exam mode: strings owner step",
    "## Exam mode: leak tests",
)


def test_decisions_record_exam_mode_decisions():
    lines = DECISIONS.read_text(encoding="utf-8").splitlines()
    for heading in EXAM_MODE_HEADINGS:
        assert heading in lines, f"docs/decisions.md lacks {heading!r}"


def _scheduling_section() -> str:
    text = DECISIONS.read_text(encoding="utf-8")
    assert SCHEDULING_HEADING in text.splitlines(), "docs/decisions.md lacks the ruling 48 section"
    return text.split(SCHEDULING_HEADING, 1)[1].split("\n## ", 1)[0]


def test_decisions_link_old_scheduling_notes_to_the_replacement():
    text = DECISIONS.read_text(encoding="utf-8")
    link = '"Scheduling and reminders: the roadmap replaces ruling 48"'
    assert text.count(link) >= 2, "the superseded notes must link to the ruling 48 replacement"


def test_decisions_ruling_48_section_states_quieting_permission_and_schema():
    section = _scheduling_section()
    assert "ignored" in section
    assert "The notifications permission is optional" in section
    assert "No schema changed" in section


def test_extension_doc_describes_goal_reminder_and_first_run():
    text = EXTENSION_DOC.read_text(encoding="utf-8")
    assert "## Goals, daily guidance and reminders" in text
    assert "PATCH /v1/tracks/{track_id}/goals/{goal_id}" in text
    assert "fireReminder" in text
    assert "weeklyPaceMessage" in text
    assert "isFirstRunFinished" in text
    assert "so the owner adds it by hand" not in text


def test_core_doc_names_goal_date_route_and_next_step():
    text = CORE_DOC.read_text(encoding="utf-8")
    assert "PATCH /v1/tracks/{id}/goals/{goal_id}" in text
    assert "`next_step`" in text
    assert "@router.patch(" in TRACK_GOALS_ROUTES.read_text(encoding="utf-8")


def test_roadmap_marks_scheduling_and_reminders_done():
    text = ROADMAP.read_text(encoding="utf-8")
    assert "## Scheduling and reminders (owner decision 8)" in text
    assert "Done:" in text
    assert "Open: none" in text


def test_decisions_record_owner_decision_10_and_how_it_is_met():
    text = DECISIONS.read_text(encoding="utf-8")
    assert OWNER_DECISION_10 in text.splitlines()
    section = text.split(OWNER_DECISION_10, 1)[1].split("\n## ", 1)[0]
    assert "kata plans and tracks; the course site shows lessons and runs exams" in section
    assert "The course site shows the lesson" in section
    assert "the check stays in the side panel" in section
    assert "A lesson is written when the person opens it" in section
    assert "The outline needs no model" in section


def test_core_doc_describes_path_course_tables_states_and_refusals():
    text = CORE_DOC.read_text(encoding="utf-8")
    assert "### Path course (`kind` `path`)" in text
    for name in (
        "0045",
        "course_lesson_answer",
        "course_path_goal_uidx",
        "outline_accepted_at",
        "`generating`",
        "lesson_started",
        "no_sources",
        "course_is_path",
        "quote_on_text",
        "daily_next_step",
    ):
        assert name in text, f"docs/modules/core.md lacks {name!r}"
    assert "13c. Course path (F14)" in ARCHITECTURE.read_text(encoding="utf-8")


def test_core_doc_keeps_drill_flow_as_it_works():
    text = CORE_DOC.read_text(encoding="utf-8")
    assert "Drill course flow (`kind` `drill`, the default" in text
    assert "1. `POST /v1/courses` (`create_course_route`" in text


def test_worker_doc_and_line_formats_list_course_lesson():
    worker = WORKER_DOC.read_text(encoding="utf-8")
    assert "## Course lesson job (`course.lesson`)" in worker
    assert "course_lesson.py" in worker
    formats = LINE_FORMATS_DOC.read_text(encoding="utf-8")
    assert "### course lesson (`course.lesson`, `handle` in `course_lesson.py`)" in formats
    for tag in ("EXPLAIN:", "EXAMPLE:", "QUOTE:", "PRACTICE:", "GAP:", "CARD:", "CHECK:"):
        assert f"`{tag}" in formats, f"model-line-formats lacks the {tag} line"


def test_extension_doc_describes_path_screens_and_entries():
    text = EXTENSION_DOC.read_text(encoding="utf-8")
    assert "## Course path screens (F14)" in text
    for name in ("PLAN_REFUSAL_COPY", "PATH_COPY", "TODAY_COPY.openPath", "generateNotice"):
        assert name in text, f"docs/modules/extension.md lacks {name!r}"
    assert "`exam_mode`" in text


def test_roadmap_marks_f14_done():
    text = ROADMAP.read_text(encoding="utf-8")
    assert "## Courses as a guided path (F14, owner decision 10)" in text
    section = text.split("## Courses as a guided path (F14, owner decision 10)", 1)[1]
    section = section.split("\n## ", 1)[0]
    assert "Done:" in section
    assert "Open: none in this item." in section


def test_course_path_docs_cite_no_lines():
    for path in PATH_DOCS:
        text = path.read_text(encoding="utf-8")
        assert not re.search(r"\.(py|ts|tsx|md|sql|rs|json|toml):\d+", text), (
            f"{path.name} cites a line number"
        )


def test_no_personal_or_provider_names_in_docs():
    for path in (README, DECISIONS):
        text = path.read_text(encoding="utf-8")
        for word in FORBIDDEN:
            assert not re.search(rf"\b{re.escape(word)}\b", text, re.IGNORECASE), (
                f"{path.name} contains {word!r}"
            )


def test_no_home_directory_paths_in_docs():
    for path in sorted((ROOT / "docs").rglob("*.md")):
        text = path.read_text(encoding="utf-8")
        assert not HOME_PATH.search(text), (
            f"{path.relative_to(ROOT)} has a home-directory path"
        )


def _rule_rows(text: str) -> list[list[str]]:
    """Return the cells of each rule row: the first cell is a backticked code."""
    rows = []
    for line in text.splitlines():
        if not line.startswith("|"):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if re.fullmatch(r"`[a-z_]+`", cells[0]):
            rows.append(cells)
    return rows


def _section(text: str, heading: str) -> str:
    match = re.search(rf"^## {re.escape(heading)}\n(.*?)(?=^## |\Z)", text, re.M | re.S)
    assert match, f"missing heading '## {heading}'"
    return match.group(1)


def test_dojo_rules_rows_name_code_and_source():
    rows = _rule_rows(DOJO_RULES_DOC.read_text(encoding="utf-8"))
    assert rows
    for cells in rows:
        assert len(cells) == 5, cells[0]
        assert re.fullmatch(
            r"`crates/dojo-core/src/validate/[a-z_]+\.rs` `[a-z_]+`", cells[3]
        ), f"{cells[0]} has no source file and symbol"


def test_dojo_rules_mark_each_rule_and_list_unmet_under_not_covered():
    text = DOJO_RULES_DOC.read_text(encoding="utf-8")
    rows = _rule_rows(text)
    assert all(cells[4] in ("met", "not met") for cells in rows)
    unmet = {cells[0].strip("`") for cells in rows if cells[4] == "not met"}
    listed = set(re.findall(r"^- `([a-z_]+)`$", _section(text, "Not covered"), re.M))
    assert unmet == listed


def test_dojo_rules_not_found_section_names_files_read():
    text = DOJO_RULES_DOC.read_text(encoding="utf-8")
    header = text.split("## Rules")[0]
    assert "Files read:" in header
    header_files = set(re.findall(r"`([^`]+)`", header))
    not_found = _section(text, "Not found")
    assert "files read" in not_found.lower()
    bullets = re.findall(r"^- (.+)$", not_found, re.M)
    assert bullets
    for bullet in bullets:
        named = set(re.findall(r"`([^`]+)`", bullet))
        assert named & header_files, f"Not found bullet names no file read: {bullet[:60]}"


def test_dojo_rules_source_files_are_listed_in_files_read():
    text = DOJO_RULES_DOC.read_text(encoding="utf-8")
    header = text.split("## Rules")[0]
    for cells in _rule_rows(text):
        source_file = re.search(r"`crates/[^`]+/([a-z_]+\.rs)`", cells[3])
        assert source_file, f"{cells[0]} has no source file"
        assert f"`{source_file.group(1)}`" in header, (
            f"{cells[0]} cites {source_file.group(1)}, which Files read does not list"
        )
