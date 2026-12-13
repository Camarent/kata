"""Answer-detection rules: the checks on the rules file, the shipped rules, and the rules route."""

from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from kata_core.api.app import create_app
from kata_core.api.deps import get_conn, get_validator
from kata_core.config import EXAMPLE_PATH, Config, load_config
from kata_core.exam_mode.rules import SHIPPED_RULES_PATH, Rule, RuleSet, RulesError, load_rules
from support.oidc import FakeOidcValidator, bearer_for
from support.scratch_db import ScratchDatabase

MAX_RULES = 2
MAX_SELECTOR_CHARS = 40
SHIPPED_IDS = ["role-radiogroup", "role-listbox", "native-radio", "native-checkbox"]


def _rule(**overrides: Any) -> dict[str, Any]:
    rule: dict[str, Any] = {
        "id": "role-radiogroup",
        "container": "[role='radiogroup']",
        "option": "input[type='radio']",
        "question": "legend",
        "picked": "aria-checked",
    }
    rule.update(overrides)
    return rule


def _write(path: Path, rules: list[Any], version: Any = 1) -> Path:
    path.write_text(json.dumps({"version": version, "rules": rules}), encoding="utf-8")
    return path


def _load(path: Path) -> RuleSet:
    return load_rules(
        path, allowed_root=path.parent, max_rules=MAX_RULES, max_selector_chars=MAX_SELECTOR_CHARS
    )


def test_valid_rules_file_loads(tmp_path: Path) -> None:
    path = _write(tmp_path / "rules.json", [_rule()])
    rule_set = _load(path)
    assert rule_set.version == 1
    assert [r.id for r in rule_set.rules] == ["role-radiogroup"]


def test_rejects_path_with_dotdot_that_leaves_allowed_root(tmp_path: Path) -> None:
    allowed = tmp_path / "rules"
    allowed.mkdir()
    _write(tmp_path / "outside.json", [_rule()])
    path = allowed / ".." / "outside.json"
    with pytest.raises(RulesError, match="outside the allowed folder"):
        load_rules(
            path, allowed_root=allowed, max_rules=MAX_RULES, max_selector_chars=MAX_SELECTOR_CHARS
        )


def test_rejects_sibling_folder_that_shares_the_root_prefix(tmp_path: Path) -> None:
    allowed = tmp_path / "rules"
    allowed.mkdir()
    sibling = tmp_path / "rules-other"
    sibling.mkdir()
    path = _write(sibling / "rules.json", [_rule()])
    with pytest.raises(RulesError, match="outside the allowed folder"):
        load_rules(
            path, allowed_root=allowed, max_rules=MAX_RULES, max_selector_chars=MAX_SELECTOR_CHARS
        )


def test_rejects_symlink_in_allowed_root_pointing_outside(tmp_path: Path) -> None:
    allowed = tmp_path / "rules"
    allowed.mkdir()
    target = _write(tmp_path / "outside.json", [_rule()])
    link = allowed / "rules.json"
    link.symlink_to(target)
    with pytest.raises(RulesError, match="outside the allowed folder"):
        load_rules(
            link, allowed_root=allowed, max_rules=MAX_RULES, max_selector_chars=MAX_SELECTOR_CHARS
        )


def test_rejects_file_name_that_is_not_json(tmp_path: Path) -> None:
    path = _write(tmp_path / "rules.txt", [_rule()])
    with pytest.raises(RulesError, match="must be a .json file"):
        _load(path)


def test_normal_file_inside_allowed_root_loads(tmp_path: Path) -> None:
    allowed = tmp_path / "rules"
    allowed.mkdir()
    path = _write(allowed / "rules.json", [_rule()])
    rule_set = load_rules(
        path, allowed_root=allowed, max_rules=MAX_RULES, max_selector_chars=MAX_SELECTOR_CHARS
    )
    assert [r.id for r in rule_set.rules] == ["role-radiogroup"]


def test_file_loads_when_allowed_root_is_the_filesystem_root(tmp_path: Path) -> None:
    path = _write(tmp_path / "rules.json", [_rule()])
    rule_set = load_rules(
        path,
        allowed_root=Path(path.anchor),
        max_rules=MAX_RULES,
        max_selector_chars=MAX_SELECTOR_CHARS,
    )
    assert [r.id for r in rule_set.rules] == ["role-radiogroup"]


def test_rejects_unreadable_json(tmp_path: Path) -> None:
    path = tmp_path / "rules.json"
    path.write_text("{not json", encoding="utf-8")
    with pytest.raises(RulesError, match="cannot be read as JSON"):
        _load(path)


def test_rejects_deeply_nested_json(tmp_path: Path) -> None:
    path = tmp_path / "rules.json"
    path.write_text("[" * 100000, encoding="utf-8")
    with pytest.raises(RulesError, match="cannot be read as JSON"):
        _load(path)


def test_rejects_non_integer_version(tmp_path: Path) -> None:
    path = _write(tmp_path / "rules.json", [_rule()], version="1")
    with pytest.raises(RulesError, match="version must be an integer"):
        _load(path)


def test_accepts_rules_up_to_max_rules(tmp_path: Path) -> None:
    path = _write(tmp_path / "rules.json", [_rule(), _rule(id="second")])
    assert len(_load(path).rules) == MAX_RULES


def test_rejects_more_rules_than_max_rules(tmp_path: Path) -> None:
    rules = [_rule(), _rule(id="second"), _rule(id="third")]
    path = _write(tmp_path / "rules.json", rules)
    with pytest.raises(RulesError, match="over max_rules"):
        _load(path)


def test_rejects_rule_with_missing_key(tmp_path: Path) -> None:
    rule = _rule()
    del rule["picked"]
    path = _write(tmp_path / "rules.json", [rule])
    with pytest.raises(RulesError, match="exactly the keys"):
        _load(path)


def test_rejects_picked_outside_the_three_markers(tmp_path: Path) -> None:
    path = _write(tmp_path / "rules.json", [_rule(picked="data-checked")])
    with pytest.raises(RulesError, match="picked must be one of"):
        _load(path)


def test_accepts_rule_with_group_by_name_or_scope(tmp_path: Path) -> None:
    path = _write(
        tmp_path / "rules.json", [_rule(groupBy="name"), _rule(id="second", groupBy="scope")]
    )
    assert [r.groupBy for r in _load(path).rules] == ["name", "scope"]


def test_rule_without_group_by_loads_with_none(tmp_path: Path) -> None:
    path = _write(tmp_path / "rules.json", [_rule()])
    assert _load(path).rules[0].groupBy is None


def test_rejects_rule_with_unknown_group_by(tmp_path: Path) -> None:
    path = _write(tmp_path / "rules.json", [_rule(groupBy="color")])
    with pytest.raises(RulesError, match="groupBy must be one of"):
        _load(path)


def test_rejects_rule_with_an_unknown_extra_key(tmp_path: Path) -> None:
    path = _write(tmp_path / "rules.json", [_rule(extra="x")])
    with pytest.raises(RulesError, match="exactly the keys"):
        _load(path)


def test_accepts_selector_at_max_selector_chars(tmp_path: Path) -> None:
    path = _write(tmp_path / "rules.json", [_rule(option="a" * MAX_SELECTOR_CHARS)])
    assert len(_load(path).rules) == 1


def test_rejects_selector_over_max_selector_chars(tmp_path: Path) -> None:
    path = _write(tmp_path / "rules.json", [_rule(option="a" * (MAX_SELECTOR_CHARS + 1))])
    with pytest.raises(RulesError, match="over max_selector_chars"):
        _load(path)


@pytest.mark.parametrize(
    "bad", ["<script>", "div > span", "a;b"], ids=["open-angle", "child-combinator", "semicolon"]
)
def test_rejects_selector_with_angle_bracket_or_semicolon(tmp_path: Path, bad: str) -> None:
    path = _write(tmp_path / "rules.json", [_rule(question=bad)])
    with pytest.raises(RulesError, match="angle bracket or semicolon"):
        _load(path)


QUESTION_SELECTOR = "legend, label, h1, h2, h3, h4, h5, h6, [role='heading']"
# The groups of findGroups in extension/src/examModeReader.ts, field by field: each rule container
# with its options, and for the native rules a groupBy split (radios by input name, checkboxes by
# nearest fieldset or form) over the whole body.
EXPECTED_SHIPPED = (
    Rule(
        id="role-radiogroup",
        container="[role='radiogroup']",
        option="input[type='radio'], input[type='checkbox'], [role='radio'], [role='checkbox'], [role='option']",
        question=QUESTION_SELECTOR,
        picked="aria-checked",
    ),
    Rule(
        id="role-listbox",
        container="[role='listbox']",
        option="[role='option']",
        question=QUESTION_SELECTOR,
        picked="aria-selected",
    ),
    Rule(
        id="native-radio",
        container="body",
        option="input[type='radio']",
        question=QUESTION_SELECTOR,
        picked="checked",
        groupBy="name",
    ),
    Rule(
        id="native-checkbox",
        container="body",
        option="input[type='checkbox']",
        question=QUESTION_SELECTOR,
        picked="checked",
        groupBy="scope",
    ),
)


def test_shipped_rules_are_the_reader_groups() -> None:
    rule_set = load_rules(
        SHIPPED_RULES_PATH,
        allowed_root=SHIPPED_RULES_PATH.parent,
        max_rules=50,
        max_selector_chars=300,
    )
    assert rule_set.rules == EXPECTED_SHIPPED


def test_extension_default_rules_match_the_shipped_file() -> None:
    extension_path = (
        Path(__file__).resolve().parents[2] / "extension" / "src" / "examModeRules.default.json"
    )
    shipped = json.loads(SHIPPED_RULES_PATH.read_text(encoding="utf-8"))
    bundled = json.loads(extension_path.read_text(encoding="utf-8"))
    assert bundled == shipped


def _config(cfg: Config, rules_path: str) -> Config:
    """A copy of `cfg` whose exam_mode rules_path is `rules_path`."""
    sections = {section: dict(values) for section, values in cfg.sections.items()}
    sections["exam_mode"]["rules_path"] = rules_path
    return Config(sections=sections)


@pytest.fixture
def rules_client(db: ScratchDatabase, cfg: Config) -> Iterator[Any]:
    def _make(rules_path: str) -> TestClient:
        app = create_app(_config(cfg, rules_path))

        def _test_conn() -> Iterator[psycopg.Connection[Any]]:
            with db.connect() as conn:
                yield conn

        app.dependency_overrides[get_conn] = _test_conn
        app.dependency_overrides[get_validator] = FakeOidcValidator
        return TestClient(app)

    yield _make


def test_rules_route_returns_shipped_rules_for_signed_in_user(
    rules_client: Any, db: ScratchDatabase
) -> None:
    client = rules_client("")
    headers = bearer_for(db, "rules-reader")
    response = client.get("/exam-mode/rules", headers=headers)
    assert response.status_code == 200
    body = response.json()
    assert body["version"] == 1
    assert [rule["id"] for rule in body["rules"]] == SHIPPED_IDS


def test_rules_route_reads_the_file_on_each_request(
    rules_client: Any, db: ScratchDatabase, tmp_path: Path
) -> None:
    path = _write(tmp_path / "rules.json", [_rule(id="first")])
    client = rules_client(str(path))
    headers = bearer_for(db, "rules-owner")
    assert [r["id"] for r in client.get("/exam-mode/rules", headers=headers).json()["rules"]] == [
        "first"
    ]
    _write(path, [_rule(id="second")])
    assert [r["id"] for r in client.get("/exam-mode/rules", headers=headers).json()["rules"]] == [
        "second"
    ]


def test_rules_route_answers_503_without_the_path_when_file_is_bad(
    rules_client: Any, db: ScratchDatabase, tmp_path: Path
) -> None:
    path = tmp_path / "rules.json"
    path.write_text("{not json", encoding="utf-8")
    client = rules_client(str(path))
    headers = bearer_for(db, "rules-bad")
    response = client.get("/exam-mode/rules", headers=headers)
    assert response.status_code == 503
    assert str(path) not in response.text


def test_example_config_has_rules_keys() -> None:
    cfg = load_config(EXAMPLE_PATH, env={})
    assert cfg.get("exam_mode", "rules_path") == ""
    assert cfg.get("exam_mode", "max_rules") == 50
    assert cfg.get("exam_mode", "max_selector_chars") == 300
