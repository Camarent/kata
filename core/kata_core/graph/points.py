"""Graph points: one question and answer on a concept, its sources, and its trust.

Identity: a point is found by (canonical concept, owner, norm question), with a fallback on
(canonical concept, owner, norm quote). Rescans only add or update: nothing is deleted.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

import psycopg
from psycopg import sql

from kata_core.graph.concepts import canonical_concept_id
from kata_core.graph.normalise import norm
from kata_core.graph.versions import Entity, changed_pair, write_version

_POINT_COLUMNS = (
    "question",
    "answer",
    "quote",
    "priority",
    "qtype",
    "claim_source",
    "model",
    "prompt_version",
)
SOLID_SOURCE_COUNT = 2
SOLID_USER_COUNT = 2
_TRUST_ENTITIES: dict[str, Entity] = {"kg_points": "point", "kg_concepts": "concept"}


def owner_user_id_for(row: Mapping[str, Any], user_id: int) -> int | None:
    """Return None for a public row, else the scanning user. A missing or unknown scope is private."""
    return None if row.get("scope") == "public" else user_id


def _point_trust(source_count: int) -> str:
    return "solid" if source_count >= SOLID_SOURCE_COUNT else "provisional"


def _find_point(
    conn: psycopg.Connection[Any],
    concept_id: int,
    owner_user_id: int | None,
    norm_question: str,
    norm_quote: str,
) -> int | None:
    rows = conn.execute(
        "SELECT id, identity_key, quote FROM kg_points "
        "WHERE concept_id = %s AND owner_user_id IS NOT DISTINCT FROM %s ORDER BY id",
        (concept_id, owner_user_id),
    ).fetchall()
    by_question = [int(r[0]) for r in rows if r[1] == norm_question]
    if by_question:
        return by_question[0]
    if not norm_quote:
        return None
    by_quote = [int(r[0]) for r in rows if norm(r[2]) == norm_quote]
    return by_quote[0] if by_quote else None


def _insert_point(
    conn: psycopg.Connection[Any],
    concept_id: int,
    owner_user_id: int | None,
    norm_question: str,
    fields: Mapping[str, Any],
) -> int:
    row = conn.execute(
        "INSERT INTO kg_points (concept_id, question, answer, quote, priority, qtype, claim_source, "
        "owner_user_id, identity_key, model, prompt_version) "
        "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING id",
        (
            concept_id,
            fields["question"],
            fields["answer"],
            fields["quote"],
            fields["priority"],
            fields["qtype"],
            fields["claim_source"],
            owner_user_id,
            norm_question,
            fields["model"],
            fields["prompt_version"],
        ),
    ).fetchone()
    if row is None:
        raise RuntimeError("graph upsert: INSERT ... RETURNING id returned no row")
    point_id = int(row[0])
    write_version(conn, "point", point_id, "create", None, dict(fields))
    return point_id


def _update_point(conn: psycopg.Connection[Any], point_id: int, fields: Mapping[str, Any]) -> None:
    old_row = conn.execute(
        f"SELECT {', '.join(_POINT_COLUMNS)} FROM kg_points WHERE id = %s", (point_id,)
    ).fetchone()
    if old_row is None:
        raise RuntimeError(f"point {point_id} vanished during upsert")
    before, after = changed_pair(dict(zip(_POINT_COLUMNS, old_row, strict=True)), dict(fields))
    if not before:
        return
    conn.execute(
        "UPDATE kg_points SET question = %s, answer = %s, quote = %s, priority = %s, qtype = %s, "
        "claim_source = %s, model = %s, prompt_version = %s WHERE id = %s",
        (
            fields["question"],
            fields["answer"],
            fields["quote"],
            fields["priority"],
            fields["qtype"],
            fields["claim_source"],
            fields["model"],
            fields["prompt_version"],
            point_id,
        ),
    )
    write_version(conn, "point", point_id, "update", before, after)


def _add_source(conn: psycopg.Connection[Any], point_id: int, source_id: int, quote: str) -> None:
    conn.execute(
        "INSERT INTO kg_point_sources (point_id, source_id, quote) VALUES (%s, %s, %s) "
        "ON CONFLICT (point_id, source_id) DO NOTHING",
        (point_id, source_id, quote),
    )


def _set_trust(conn: psycopg.Connection[Any], table: str, row_id: int, new_trust: str) -> None:
    """Set `trust` on a kg_points or kg_concepts row and write an update version row when it changed."""
    if table not in _TRUST_ENTITIES:
        raise ValueError(
            f"trust cannot be set on table {table!r}; expected kg_points or kg_concepts"
        )
    entity = _TRUST_ENTITIES[table]
    table_name = sql.Identifier(table)
    row = conn.execute(
        sql.SQL("SELECT trust FROM {} WHERE id = %s").format(table_name), (row_id,)
    ).fetchone()
    if row is None:
        raise RuntimeError(f"{table} row {row_id} vanished during trust update")
    before, after = changed_pair({"trust": row[0]}, {"trust": new_trust})
    if not before:
        return
    conn.execute(
        sql.SQL("UPDATE {} SET trust = %s WHERE id = %s").format(table_name), (new_trust, row_id)
    )
    write_version(conn, entity, row_id, "update", before, after)


def _refresh_trust(conn: psycopg.Connection[Any], point_id: int, concept_id: int) -> None:
    row = conn.execute(
        "SELECT count(DISTINCT ps.source_id), count(DISTINCT s.user_id) "
        "FROM kg_point_sources ps JOIN kg_sources s ON s.id = ps.source_id "
        "WHERE ps.point_id = %s",
        (point_id,),
    ).fetchone()
    if row is None:
        raise RuntimeError(f"point {point_id} source count returned no row")
    source_count, user_count = int(row[0]), int(row[1])
    trust = _point_trust(source_count)
    _set_trust(conn, "kg_points", point_id, trust)
    if trust == "solid" and user_count >= SOLID_USER_COUNT:
        _set_trust(conn, "kg_concepts", concept_id, "solid")


def set_row_trust(conn: psycopg.Connection[Any], table: str, row_id: int, new_trust: str) -> None:
    """Public trust setter for a kg_points or kg_concepts row, used by study reports.

    Raises ValueError for any other table. Writes an update version row when the trust changed.
    """
    _set_trust(conn, table, row_id, new_trust)


def upsert_point(
    conn: psycopg.Connection[Any],
    user_id: int,
    concept_id: int,
    row: Mapping[str, Any],
    source_id: int,
    model: str,
    prompt_version: str,
) -> int:
    """Return the id of the point for `row` on the canonical concept of `concept_id`, creating or updating it.

    `row` is one parsed POINT: question, answer, quote, level, type, claim_source and scope. The
    point gets the owner from `owner_user_id_for`, adds `source_id` to its sources, and takes the
    trust of its source count. Raises ValueError when the question has nothing to compare.
    """
    question = row["question"]
    norm_question = norm(question)
    if not norm_question:
        raise ValueError(f"point question {question!r} has nothing to compare")
    concept = canonical_concept_id(conn, concept_id)
    owner_user_id = owner_user_id_for(row, user_id)
    fields: dict[str, Any] = {
        "question": question,
        "answer": row["answer"],
        "quote": row["quote"],
        "priority": row["level"],
        "qtype": row["type"],
        "claim_source": row.get("claim_source"),
        "model": model,
        "prompt_version": prompt_version,
    }
    point_id = _find_point(conn, concept, owner_user_id, norm_question, norm(row["quote"]))
    if point_id is None:
        point_id = _insert_point(conn, concept, owner_user_id, norm_question, fields)
    else:
        _update_point(conn, point_id, fields)
    _add_source(conn, point_id, source_id, row["quote"])
    _refresh_trust(conn, point_id, concept)
    return point_id
