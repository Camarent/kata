"""Shared JSON reply parsing for the worker: strip a code fence, repair missing closers once, else raise."""

from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Any

FENCE = "```"
CLOSER_OF = {"{": "}", "[": "]"}
# A real reply nests a few levels; this stays far below the default recursion limit of the decoder.
MAX_NESTING = 200


def strip_fence(text: str) -> str:
    """Drop a markdown code fence around the reply, if present. Shared by the handlers and smoke."""
    stripped = text.strip()
    if not stripped.startswith(FENCE):
        return stripped
    lines = stripped.splitlines()[1:]
    if lines and lines[-1].strip() == FENCE:
        lines = lines[:-1]
    return "\n".join(lines).strip()


class ReplyJsonError(ValueError):
    """The model reply is not JSON, even after the missing closers are added. The message holds no reply text."""


def _scan(text: str) -> Iterator[tuple[str, bool]]:
    """Yield (char, inside_string) for each char of `text`. Escaped quotes do not end a string."""
    in_string = False
    escaped = False
    for char in text:
        yield char, in_string
        if in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
        elif char == '"':
            in_string = True


def _missing_closers(text: str) -> str:
    """The closers that finish the open objects and arrays of `text`, innermost first.

    Brackets inside a string value are not counted.
    """
    open_closers: list[str] = []
    for char, inside in _scan(text):
        if inside:
            continue
        if char in CLOSER_OF:
            open_closers.append(CLOSER_OF[char])
        elif char in "}]" and open_closers:
            open_closers.pop()
    return "".join(reversed(open_closers))


def _insert_closers(text: str) -> str:
    """`text` with each missing closer put before the closer that shows it is missing.

    A closer that does not match the innermost open bracket closes the open brackets above its
    match first (for example `{"a": [1}` becomes `{"a": [1]}`). The closers still open at the end
    are appended, innermost first.
    """
    out: list[str] = []
    open_closers: list[str] = []
    for char, inside in _scan(text):
        if inside:
            out.append(char)
            continue
        if char in CLOSER_OF:
            open_closers.append(CLOSER_OF[char])
        elif char in "}]" and char in open_closers:
            while open_closers[-1] != char:
                out.append(open_closers.pop())
            open_closers.pop()
        out.append(char)
    out.extend(reversed(open_closers))
    return "".join(out)


def _too_deep(text: str) -> bool:
    """True when `text` opens more than MAX_NESTING objects or arrays at once (brackets in strings do not count)."""
    depth = 0
    for char, inside in _scan(text):
        if inside:
            continue
        if char in CLOSER_OF:
            depth += 1
            if depth > MAX_NESTING:
                return True
        elif char in "}]" and depth:
            depth -= 1
    return False


def _loads(text: str) -> Any:
    """json.loads that raises ValueError for a reply nested too deep for the decoder.

    The depth is capped here, not left to the decoder: how deep it goes before RecursionError differs
    between Python builds.
    """
    if _too_deep(text):
        raise ValueError("model reply is nested too deep to decode")
    try:
        return json.loads(text)
    except RecursionError as err:
        raise ValueError("model reply is nested too deep to decode") from err


def parse_model_json(reply: str) -> tuple[Any, bool]:
    """Return (data, repaired) from a model reply.

    `repaired` is True only when closers were added to make the reply parse. Raise
    ReplyJsonError when the reply is not JSON, even after that repair.
    """
    body = strip_fence(reply)
    try:
        return _loads(body), False
    except ValueError:
        pass
    for candidate in (body + _missing_closers(body), _insert_closers(body)):
        try:
            return _loads(candidate), True
        except ValueError:
            pass
    raise ReplyJsonError("model reply is not valid JSON, even after adding missing closers")
