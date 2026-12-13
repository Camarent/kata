"""Answer-detection rules for exam mode: a JSON list of selector rules, read and checked on every call.

A rule names how the browser page shows one question: `container` finds the element that holds the
choices, `option` finds each choice inside it, `question` finds the text before it, and `picked`
names the attribute or property that marks the chosen choice. A rule may also carry `groupBy`:
`name` splits the options of each container into one group per input name, `scope` groups them by
their nearest fieldset or form. The extension reads the rules; this module only loads and checks
them. Nothing here reads the clock or keeps state between calls.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

PICKED_MARKERS = ("checked", "aria-checked", "aria-selected")
GROUP_BY_KINDS = ("name", "scope")
RULE_KEYS = frozenset({"id", "container", "option", "question", "picked"})
OPTIONAL_RULE_KEYS = frozenset({"groupBy"})
SELECTOR_KEYS = ("container", "option", "question")
FORBIDDEN_SELECTOR_CHARS = ("<", ">", ";")
SHIPPED_RULES_PATH = Path(__file__).with_name("default_rules.json")
RULES_SUFFIX = ".json"


class RulesError(ValueError):
    """The rules file cannot be read or does not pass the checks. The message names the failed check."""


@dataclass(frozen=True, slots=True)
class Rule:
    id: str
    container: str
    option: str
    question: str
    picked: str
    groupBy: str | None = None


@dataclass(frozen=True, slots=True)
class RuleSet:
    version: int
    rules: tuple[Rule, ...]


def load_rules(
    path: Path, *, allowed_root: Path, max_rules: int, max_selector_chars: int
) -> RuleSet:
    """Read and check the rules file at `path`. Raises RulesError on any failed check.

    The real path (symlinks and `..` resolved) must be inside the real `allowed_root` and end in
    `.json`. Both checks run before the file is read.
    """
    real_path = os.path.realpath(path)
    # join with "" adds one trailing separator, and none when the root already ends in one
    if not real_path.startswith(os.path.join(os.path.realpath(allowed_root), "")):
        raise RulesError("rules file is outside the allowed folder")
    if not real_path.endswith(RULES_SUFFIX):
        raise RulesError("rules file must be a .json file")
    try:
        raw = json.loads(Path(real_path).read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, RecursionError) as exc:
        raise RulesError(f"rules file cannot be read as JSON: {exc}") from exc
    if not isinstance(raw, dict):
        raise RulesError("rules file must be a JSON object with version and rules")
    version = raw.get("version")
    if type(version) is not int:
        raise RulesError("rules file version must be an integer")
    items = raw.get("rules")
    if not isinstance(items, list):
        raise RulesError("rules file rules must be a list")
    if len(items) > max_rules:
        raise RulesError(f"rules file has {len(items)} rules, over max_rules {max_rules}")
    rules = tuple(_rule(item, max_selector_chars) for item in items)
    return RuleSet(version=version, rules=rules)


def _rule(item: Any, max_selector_chars: int) -> Rule:
    keys = set(item) if isinstance(item, dict) else set()
    if not RULE_KEYS <= keys or keys - RULE_KEYS - OPTIONAL_RULE_KEYS:
        raise RulesError(
            f"each rule must have exactly the keys {sorted(RULE_KEYS | OPTIONAL_RULE_KEYS)}"
        )
    for key in sorted(RULE_KEYS):
        if not isinstance(item[key], str) or item[key] == "":
            raise RulesError(f"rule field {key} must be a non-empty string")
    for key in SELECTOR_KEYS:
        _check_selector(item["id"], key, item[key], max_selector_chars)
    if item["picked"] not in PICKED_MARKERS:
        raise RulesError(f"rule {item['id']} picked must be one of {', '.join(PICKED_MARKERS)}")
    group_by = item.get("groupBy")
    if group_by is not None and group_by not in GROUP_BY_KINDS:
        raise RulesError(f"rule {item['id']} groupBy must be one of {', '.join(GROUP_BY_KINDS)}")
    return Rule(**{key: item[key] for key in sorted(RULE_KEYS)}, groupBy=group_by)


def _check_selector(rule_id: str, key: str, selector: str, max_selector_chars: int) -> None:
    if len(selector) > max_selector_chars:
        raise RulesError(f"rule {rule_id} {key} is over max_selector_chars {max_selector_chars}")
    if any(char in selector for char in FORBIDDEN_SELECTOR_CHARS):
        raise RulesError(f"rule {rule_id} {key} has an angle bracket or semicolon")
