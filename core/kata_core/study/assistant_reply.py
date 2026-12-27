"""Assistant free text (task-13): queue a tutor ask for a typed turn and store its REPLY as a kata turn.

`queue_reply` builds the prompt from the page title, the selection and the top anchors of the
concept the turn names, so the tutor builds on what the learner already knows. `apply_reply` is the
purpose target for ASSISTANT: it stores one kata turn linked to the ask id. A reply with no REPLY
line stores nothing.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

import psycopg

from kata_core.config import process_config
from kata_core.graph.reads import concept_detail
from kata_core.study.asks import ASSISTANT, TUTOR, Ask, queue_ask
from kata_core.study.explain_back import anchor_names
from kata_core.study.lines import ParsedLine
from kata_core.study.prompts import build_assistant_prompt

CONVERSATION_KEY = "conversation"
REPLY_KIND = "REPLY"
# Owned here: assistant imports this module, so this module cannot import from assistant.
ROLE_KATA = "kata"


def queue_reply(
    conn: psycopg.Connection[Any],
    user_id: int,
    conversation_id: int,
    page_title: str,
    question: str,
    selection: str,
    concept_id: int | None,
    history_turns: int,
) -> int:
    """Queue the tutor ask for one free-text turn and return the job id.

    The prompt quotes the last `history_turns` turns of the conversation that have text, oldest
    first. The turn being asked is not stored yet, so it is never among them. The anchors come
    from `concept_id`; with no concept the prompt names no related concepts. The prompt fits one
    `[relay] max_chunk_bytes` (see `build_assistant_prompt`).
    Raises LookupError when `concept_id` is not visible to `user_id`.
    """
    anchors: list[str] = []
    if concept_id is not None:
        detail = concept_detail(conn, user_id, concept_id)
        if detail is None:
            raise LookupError(f"concept {concept_id} is not visible to user {user_id}")
        anchors = anchor_names(conn, user_id, detail)
    earlier = _earlier_turns(conn, conversation_id, history_turns)
    budget = process_config().get("relay", "max_chunk_bytes")
    prompt = build_assistant_prompt(
        page_title, question, selection, anchors, earlier, budget=budget
    )
    return queue_ask(conn, user_id, TUTOR, ASSISTANT, prompt, {CONVERSATION_KEY: conversation_id})


def _earlier_turns(
    conn: psycopg.Connection[Any], conversation_id: int, limit: int
) -> list[tuple[str, str]]:
    """The last `limit` (role, text) turns of the conversation with text, oldest first."""
    rows = conn.execute(
        "SELECT role, text FROM study_turns WHERE conversation_id = %s AND btrim(text) <> '' "
        "ORDER BY id DESC LIMIT %s",
        (conversation_id, max(0, limit)),
    ).fetchall()
    return [(str(role), str(text)) for role, text in reversed(rows)]


def apply_reply(
    conn: psycopg.Connection[Any], ask: Ask, parsed_lines: Sequence[ParsedLine]
) -> None:
    """Store the first REPLY line of an assistant ask as a kata turn linked to the ask.

    A reply with no REPLY line stores nothing.
    """
    reply = next((line.fields[0] for line in parsed_lines if line.kind == REPLY_KIND), None)
    if reply is None:
        return
    conn.execute(
        "INSERT INTO study_turns (conversation_id, role, text, selection, ask_id, ref_kind, ref_id) "
        "VALUES (%s, %s, %s, '', %s, NULL, NULL)",
        (ask.ref_ids[CONVERSATION_KEY], ROLE_KATA, reply, ask.job_id),
    )
