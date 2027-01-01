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
from kata_core.study.asks import ASSISTANT, TUTOR, Ask, queue_ask
from kata_core.study.lines import ParsedLine
from kata_core.study.prompts import AssistantParts, fit_assistant_prompt
from kata_core.study.tutor_context import gather_tutor_context

CONVERSATION_KEY = "conversation"
REPLY_KIND = "REPLY"
CHECK_KIND = "CHECK"
# The study_turns ref_kind of a tutor check question; its ref_id is the concept it asks about.
CHECK_REF_KIND = "tutor_check"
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
    paragraph: str = "",
) -> int:
    """Queue the tutor ask for one free-text turn and return the job id.

    The prompt quotes the last `history_turns` turns of the conversation that have text, oldest
    first. The turn being asked is not stored yet, so it is never among them. The page is the
    conversation's page_url, which `post_turn` has already set to the turn's own page_url when the
    turn carries one. The page context and the nearby concepts come from `gather_tutor_context`
    (`concept_id` gives the related concepts; no concept names none). `paragraph` is the text
    around the selection; it goes into the prompt only, never into study_turns. The prompt fits
    one `[relay] max_chunk_bytes` (see `build_assistant_prompt`).
    Raises LookupError when `concept_id` is not visible to `user_id`.
    """
    context = gather_tutor_context(
        conn, user_id, _conversation_page_url(conn, conversation_id), concept_id
    )
    earlier = _earlier_turns(conn, conversation_id, history_turns)
    budget = process_config().get("relay", "max_chunk_bytes")
    # Each check concept gets the label its number in the prompt; the ask maps the label to its id.
    checks = [
        (str(number), concept_id, name)
        for number, (concept_id, name) in enumerate(context.check_concepts, start=1)
    ]
    prompt, kept_checks = fit_assistant_prompt(
        AssistantParts(
            page_title=page_title,
            question=question,
            selection=selection,
            anchors=context.nearby,
            earlier_turns=earlier,
            page_concepts=context.page_concepts,
            page_concepts_more=context.page_concepts_more,
            mistakes=[(m.concept, m.asked, m.answer) for m in context.mistakes],
            points=context.points,
            points_more=context.points_more,
            paragraph=paragraph,
            check_concepts=[(label, name) for label, _, name in checks],
        ),
        budget,
    )
    # Only the labels the prompt lists may map: a dropped label must store nothing.
    listed = checks[:kept_checks]
    refs = {CONVERSATION_KEY: conversation_id, **{label: cid for label, cid, _ in listed}}
    # The paragraph is in the prompt only: a marked ask empties its prompt when the job ends.
    return queue_ask(conn, user_id, TUTOR, ASSISTANT, prompt, refs, scrub_prompt=bool(paragraph))


def _conversation_page_url(conn: psycopg.Connection[Any], conversation_id: int) -> str:
    """The page_url stored on the conversation; "" when it has none."""
    row = conn.execute(
        "SELECT page_url FROM study_conversations WHERE id = %s", (conversation_id,)
    ).fetchone()
    return "" if row is None else str(row[0])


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

    A reply with no REPLY line stores nothing. After the reply turn, the first CHECK line that
    names a listed concept label and has a question stores one tutor_check turn on that concept.
    """
    reply = next((line.fields[0] for line in parsed_lines if line.kind == REPLY_KIND), None)
    if reply is None:
        return
    conversation_id = ask.ref_ids[CONVERSATION_KEY]
    conn.execute(
        "INSERT INTO study_turns (conversation_id, role, text, selection, ask_id, ref_kind, ref_id) "
        "VALUES (%s, %s, %s, '', %s, NULL, NULL)",
        (conversation_id, ROLE_KATA, reply, ask.job_id),
    )
    check = _first_check(ask, parsed_lines)
    if check is None:
        return
    concept_id, question = check
    conn.execute(
        "INSERT INTO study_turns "
        "(conversation_id, role, text, selection, ask_id, ref_kind, ref_id) "
        "VALUES (%s, %s, %s, '', %s, %s, %s)",
        (conversation_id, ROLE_KATA, question, ask.job_id, CHECK_REF_KIND, concept_id),
    )


def _first_check(ask: Ask, parsed_lines: Sequence[ParsedLine]) -> tuple[int, str] | None:
    """(concept id, question) of the first CHECK line whose label the ask lists and whose question
    is not blank; None when there is none. A label is listed when the ask maps it; the conversation
    key is never a label, as labels are numbers."""
    for line in parsed_lines:
        if line.kind != CHECK_KIND:
            continue
        label, question = line.fields[0].strip(), line.fields[1].strip()
        if question and label.isdigit() and label in ask.ref_ids:
            return ask.ref_ids[label], question
    return None
