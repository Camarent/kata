"""End to end, M5: trainer progress save raises concept state.

Runs against a real migrated Postgres, through the API app. No network, no model, no trainer binary:
the trainer's progress save is a plain PUT of the progress document.
"""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi.testclient import TestClient
from kata_core.config import Config
from kata_core.knowledge.store import TRAINER_UPDATE_KIND
from kata_core.storage.concepts import concept_mark_source, create_concept
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from kata_core.trainer.store import add_item_map, create_course, set_status
from support.oidc import bearer_and_user
from support.scratch_db import ScratchDatabase

NOW = datetime.now(UTC)  # the API checks tokens against the real clock


def _token_for(
    client: TestClient, db: ScratchDatabase, cfg: Config, name: str
) -> tuple[int, dict[str, str]]:
    """Create user `name`, sign in the user, return (user id, bearer header for it)."""
    return bearer_and_user(db, name)


def test_progress_save_raises_concept_state_with_bounded_step_and_journal(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    uid, headers = _token_for(client, db, cfg, "ana")
    with db.connect() as conn:
        category = ensure_category(conn, "m5-flow")
        topic = ensure_topic(conn, category, "m5-topic", owner_user_id=None)
        concept = create_concept(conn, topic, "m5-concept", None)
        course = create_course(conn, uid, "m5-course", [concept])
        add_item_map(conn, uid, course.id, {"i1": concept})
        set_status(conn, uid, course.id, "ready")
    url = f"/v1/courses/{course.id}/progress"

    resp = client.put(
        url,
        json={"items": {"i1": {"ok": 1, "bad": 0, "stage": 0}}},
        headers={**headers, "If-Match": '"0"'},
    )

    assert resp.status_code == 200, resp.text
    assert resp.json() == {"revision": 1, "evidence_written": 1, "skipped_items": 0}
    with db.connect() as conn:
        mark = concept_mark_source(conn, uid, concept)
        rows = conn.execute(
            "SELECT detail->>'score', detail->>'state' FROM journal_entry WHERE user_id = %s AND kind = %s",
            (uid, TRAINER_UPDATE_KIND),
        ).fetchall()
    assert mark is not None
    assert mark[1] == "trainer"
    assert mark[0] == rows[0][1]
    assert len(rows) == 1
    assert 0.0 <= float(rows[0][0]) <= 1.0
