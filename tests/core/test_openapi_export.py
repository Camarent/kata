"""OpenAPI export: deterministic output, committed generated files kept in step, review routes listed."""

from __future__ import annotations

import copy
import functools
import http.client
import json
from pathlib import Path

import pytest

from kata_core.api import openapi_export
from kata_core.api.openapi_markdown import BEGIN_MARKER, END_MARKER, replace_region, routes_table
from kata_core.api.openapi_typescript import typescript_text

REPO_ROOT = Path(__file__).resolve().parents[2]
COMMITTED_SCHEMA = REPO_ROOT / "docs" / "openapi.json"
COMMITTED_TYPESCRIPT = REPO_ROOT / "extension" / "src" / "generated" / "coreApi.ts"
COMMITTED_GUIDE = REPO_ROOT / "docs" / "api.md"
REGENERATE = "`python -m kata_core.api.openapi_export`"
STUB_GUIDE = f"# Guide\n\n## Route reference (generated)\n\n{BEGIN_MARKER}\n{END_MARKER}\n"


@functools.cache
def _cached_schema() -> dict:
    return json.loads(openapi_export.schema_text())


def _schema() -> dict:
    # Built once per process; a deep copy per call so no test changes what another reads.
    return copy.deepcopy(_cached_schema())


def test_schema_text_is_deterministic() -> None:
    assert openapi_export.schema_text() == openapi_export.schema_text()


def test_committed_openapi_matches_generated_text() -> None:
    committed = COMMITTED_SCHEMA.read_text(encoding="utf-8")
    assert committed == openapi_export.schema_text(), (
        f"docs/openapi.json is stale: regenerate with {REGENERATE}"
    )


def test_committed_typescript_matches_generated_text() -> None:
    committed = COMMITTED_TYPESCRIPT.read_text(encoding="utf-8")
    assert committed == typescript_text(_schema()), (
        f"extension/src/generated/coreApi.ts is stale: regenerate with {REGENERATE}"
    )


def test_committed_guide_region_matches_generated_table() -> None:
    guide = COMMITTED_GUIDE.read_text(encoding="utf-8")
    assert replace_region(guide, routes_table(_schema())) == guide, (
        f"docs/api.md route region is stale: regenerate with {REGENERATE}"
    )


def test_schema_lists_review_routes() -> None:
    paths = _schema()["paths"]
    assert "/v1/review/tree" in paths
    assert "/v1/review/concepts" in paths


def test_plan_path_route_documents_200_with_the_existing_path() -> None:
    responses = _schema()["paths"]["/v1/tracks/{track_id}/goals/{goal_id}/course"]["post"][
        "responses"
    ]
    assert responses["200"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/PathOut"
    }
    assert responses["201"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/PathOut"
    }


def test_main_writes_all_three_files_under_given_root(tmp_path: Path) -> None:
    guide = tmp_path / "docs" / "api.md"
    guide.parent.mkdir()
    guide.write_text(STUB_GUIDE, encoding="utf-8")

    assert openapi_export.main([], root=tmp_path) == 0

    schema = _schema()
    assert (tmp_path / "docs" / "openapi.json").read_text(
        encoding="utf-8"
    ) == openapi_export.schema_text()
    typescript = tmp_path / "extension" / "src" / "generated" / "coreApi.ts"
    assert typescript.read_text(encoding="utf-8") == typescript_text(schema)
    assert guide.read_text(encoding="utf-8") == replace_region(STUB_GUIDE, routes_table(schema))


def test_main_writes_nothing_when_guide_marker_is_missing(tmp_path: Path) -> None:
    guide = tmp_path / "docs" / "api.md"
    guide.parent.mkdir()
    guide.write_text("# Guide\n", encoding="utf-8")

    with pytest.raises(ValueError, match="expected one"):
        openapi_export.main([], root=tmp_path)

    assert not (tmp_path / "docs" / "openapi.json").exists()
    assert not (tmp_path / "extension").exists()
    assert guide.read_text(encoding="utf-8") == "# Guide\n"


def test_main_with_arguments_prints_usage_and_writes_nothing(tmp_path: Path) -> None:
    assert openapi_export.main([str(tmp_path / "out.json")], root=tmp_path) == 2
    assert not (tmp_path / "out.json").exists()
    assert not (tmp_path / "docs").exists()


# (method, path, error statuses with a condition, distinctive phrase of a semantics fact or None)
JOB_AND_RELAY_OPERATIONS: list[tuple[str, str, tuple[int, ...], str | None]] = [
    ("post", "/jobs", (422,), "nothing is queued"),
    ("get", "/jobs/next", (), "nothing queued"),
    ("post", "/jobs/{job_id}/result", (404,), None),
    ("post", "/jobs/{job_id}/output", (404, 413, 422), "nothing is stored"),
    ("post", "/jobs/{job_id}/fail", (404, 422), "at most 8 entries"),
    ("get", "/jobs/{job_id}", (404,), None),
    ("get", "/jobs/{job_id}/usage", (404,), None),
    ("post", "/jobs/{job_id}/usage", (404, 422), None),
    ("get", "/jobs/{job_id}/document/file", (404,), None),
    ("post", "/relay/calls", (413,), None),
    ("get", "/relay/calls/{job_id}", (404,), None),
    ("get", "/relay/next", (400, 422), None),
    ("post", "/relay/{job_id}/result", (400, 409, 413, 422), "is recorded"),
    ("post", "/relay/{job_id}/fail", (409, 422), None),
]


@pytest.mark.parametrize(("method", "path", "statuses", "phrase"), JOB_AND_RELAY_OPERATIONS)
def test_job_and_relay_operations_document_error_statuses_and_semantics(
    method: str, path: str, statuses: tuple[int, ...], phrase: str | None
) -> None:
    operation = _schema()["paths"][path][method]
    for status in statuses:
        description = operation["responses"][str(status)]["description"]
        # FastAPI fills a blank description with the HTTP reason phrase or "Validation Error": not documented.
        fastapi_defaults = {
            "",
            "Additional Response",
            "Validation Error",
            http.client.responses.get(status, ""),
        }
        assert description not in fastapi_defaults, (
            f"{method.upper()} {path} {status} has no described condition"
        )
    if phrase is not None:
        assert phrase in operation["description"], f"{method.upper()} {path} lacks {phrase!r}"


# (method, path, error statuses with a condition, distinctive phrase of a semantics fact or None)
EXAM_MODE_OPERATIONS: list[tuple[str, str, tuple[int, ...], str | None]] = [
    ("post", "/exam-mode/sessions/{session_id}/end", (404,), "Idempotent"),
    ("get", "/exam-mode/sessions/{session_id}", (404,), None),
    ("post", "/exam-mode/sessions/{session_id}/result", (404, 422), None),
    ("post", "/exam-mode/sessions/{session_id}/signals", (404, 409, 422, 503), "already recorded"),
    (
        "post",
        "/exam-mode/sessions/{session_id}/pages",
        (404, 409, 413, 503),
        "nothing enters the lane",
    ),
    ("get", "/exam-mode/rules", (503,), "does not name the file"),
    ("post", "/exam-mode/import", (413, 422, 503), "Nothing is written to a table"),
    ("get", "/exam-mode/import/{ticket}", (404, 410), "while pending"),
    (
        "post",
        "/exam-mode/import/{ticket}/confirm",
        (404, 409, 410, 422),
        "a repeat confirm returns the same id",
    ),
    ("get", "/exam-mode/sessions/{session_id}/proposals", (404, 409), "while the session is open"),
    (
        "post",
        "/exam-mode/sessions/{session_id}/proposals/confirm",
        (404, 409, 422),
        "A repeat call returns the stored decision",
    ),
    (
        "post",
        "/exam-mode/sessions/{session_id}/proposals/dismiss",
        (404, 409, 422),
        "A repeat call returns the stored decision",
    ),
    ("post", "/exam-mode/analysis/{ticket}/output", (404, 422), "drops it as failed"),
    ("post", "/exam-mode/analysis/{ticket}/fail", (404,), "retried once"),
    ("get", "/exam-mode/analysis/{ticket}/usage", (404,), "for a question the caller leased"),
    ("post", "/exam-mode/analysis/{ticket}/usage", (404, 422), "for a question the caller leased"),
]


@pytest.mark.parametrize(("method", "path", "statuses", "phrase"), EXAM_MODE_OPERATIONS)
def test_exam_mode_operations_document_error_statuses_and_semantics(
    method: str, path: str, statuses: tuple[int, ...], phrase: str | None
) -> None:
    operation = _schema()["paths"][path][method]
    for status in statuses:
        description = operation["responses"][str(status)]["description"]
        # FastAPI fills a blank description with the HTTP reason phrase or "Validation Error": not documented.
        fastapi_defaults = {
            "",
            "Additional Response",
            "Validation Error",
            http.client.responses.get(status, ""),
        }
        assert description not in fastapi_defaults, (
            f"{method.upper()} {path} {status} has no described condition"
        )
    if phrase is not None:
        assert phrase in operation["description"], f"{method.upper()} {path} lacks {phrase!r}"


# (method, path, error statuses with a condition, distinctive phrase of a semantics fact or None)
PLAN_AND_TRACK_OPERATIONS: list[tuple[str, str, tuple[int, ...], str | None]] = [
    ("post", "/v1/tracks", (422,), "foreign module"),
    ("get", "/v1/tracks", (422,), "newest first"),
    ("get", "/v1/tracks/{track_id}", (404,), "belongs to another user"),
    ("patch", "/v1/tracks/{track_id}", (404, 422), "replaces all"),
    ("delete", "/v1/tracks/{track_id}", (404,), "it deletes the track"),
    ("post", "/v1/tracks/{track_id}/decision-points", (404, 422), "Writes no journal entry"),
    ("post", "/v1/decision-points/{point_id}/decide", (404, 422), "a bad switch"),
    ("get", "/v1/tracks/goals", (422,), "Other tracks are omitted"),
    ("post", "/v1/tracks/{track_id}/goals", (404,), "belongs to another user"),
    ("get", "/v1/tracks/{track_id}/goals", (404,), "not the caller's"),
    ("get", "/v1/tracks/{track_id}/goals/{goal_id}/sources", (404,), "not on the track"),
    ("delete", "/v1/tracks/{track_id}/goals/{goal_id}", (404,), "not on the track"),
    ("post", "/v1/tracks/{track_id}/goals/{goal_id}/sources", (404, 422), "nothing stored"),
    (
        "delete",
        "/v1/tracks/{track_id}/goals/{goal_id}/concepts/{concept_id}",
        (404,),
        "not on the track",
    ),
    ("post", "/v1/tracks/{track_id}/goals/{goal_id}/list", (404, 409, 422), "already has a list"),
]


@pytest.mark.parametrize(("method", "path", "statuses", "phrase"), PLAN_AND_TRACK_OPERATIONS)
def test_plan_and_track_operations_document_error_statuses_and_semantics(
    method: str, path: str, statuses: tuple[int, ...], phrase: str | None
) -> None:
    operation = _schema()["paths"][path][method]
    for status in statuses:
        description = operation["responses"][str(status)]["description"]
        # FastAPI fills a blank description with the HTTP reason phrase or "Validation Error": not documented.
        fastapi_defaults = {
            "",
            "Additional Response",
            "Validation Error",
            http.client.responses.get(status, ""),
        }
        assert description not in fastapi_defaults, (
            f"{method.upper()} {path} {status} has no described condition"
        )
    if phrase is not None:
        assert phrase in operation["description"], f"{method.upper()} {path} lacks {phrase!r}"


# (method, path, error statuses with a condition, distinctive phrase of a semantics fact or None)
CONCEPT_LIST_AND_MARK_OPERATIONS: list[tuple[str, str, tuple[int, ...], str | None]] = [
    ("post", "/concepts", (404, 409), "under a topic the caller can see"),
    ("post", "/concepts/merges/{merge_id}/undo", (404,), "204 again on repeat"),
    ("put", "/concepts/{concept_id}/mark", (404, 422), "visible concept"),
    ("delete", "/concepts/{concept_id}/mark", (404,), "Remove the caller's mark"),
    ("post", "/concepts/{concept_id}/aliases", (404, 409), "private alias the caller owns"),
    ("get", "/concepts/{concept_id}/aliases", (404,), "Shared aliases"),
    ("put", "/concepts/{concept_id}/ignore", (404,), "Its marks stay"),
    ("delete", "/concepts/{concept_id}/ignore", (404,), "lists again"),
    ("delete", "/concepts/{concept_id}", (404, 403), "with its marks, aliases and ignore rows"),
    ("get", "/concepts/sorted", (422,), "does not ignore"),
    ("post", "/concepts/block-state", (404, 422), "from the caller's marks"),
    ("post", "/concepts/{concept_id}/viewed", (404,), "Stamp the last-viewed time"),
    ("put", "/marks/{topic_id}", (404,), "visible topic"),
    ("delete", "/marks/{topic_id}", (404,), "Remove the caller's mark on a topic"),
    ("post", "/v1/lists", (409, 422), "Create an empty list"),
    ("get", "/v1/lists/concept/{concept_id}", (404,), "that hold"),
    ("get", "/v1/lists/{list_id}/items", (404,), "in label order"),
    ("patch", "/v1/lists/{list_id}", (404, 409, 422), "Rename the caller's list"),
    ("delete", "/v1/lists/{list_id}", (404,), "Courses made from it are kept"),
    ("post", "/v1/lists/{list_id}/concepts", (404, 422), "nothing is added then"),
    (
        "post",
        "/v1/lists/{list_id}/topics/{topic_id}",
        (404,),
        "Add every concept of a visible topic",
    ),
    ("post", "/v1/lists/{list_id}/course", (404, 422), "The list is kept"),
    (
        "delete",
        "/v1/lists/{list_id}/concepts/{concept_id}",
        (404,),
        "Remove a concept from the caller's list",
    ),
]


@pytest.mark.parametrize(("method", "path", "statuses", "phrase"), CONCEPT_LIST_AND_MARK_OPERATIONS)
def test_concept_list_and_mark_operations_document_error_statuses_and_semantics(
    method: str, path: str, statuses: tuple[int, ...], phrase: str | None
) -> None:
    operation = _schema()["paths"][path][method]
    for status in statuses:
        description = operation["responses"][str(status)]["description"]
        # FastAPI fills a blank description with the HTTP reason phrase or "Validation Error": not documented.
        fastapi_defaults = {
            "",
            "Additional Response",
            "Validation Error",
            http.client.responses.get(status, ""),
        }
        assert description not in fastapi_defaults, (
            f"{method.upper()} {path} {status} has no described condition"
        )
    if phrase is not None:
        assert phrase in operation["description"], f"{method.upper()} {path} lacks {phrase!r}"


# (method, path, error statuses with a condition, distinctive phrase of a semantics fact or None)
COURSE_AND_LEARN_OPERATIONS: list[tuple[str, str, tuple[int, ...], str | None]] = [
    ("post", "/v1/courses", (409, 422), "case, spaces and ends ignored"),
    ("get", "/v1/courses", (422,), None),
    ("get", "/v1/courses/{course_id}", (404,), None),
    ("delete", "/v1/courses/{course_id}", (404,), None),
    ("get", "/v1/courses/{course_id}/regenerate-preview", (404,), "lists the concepts that leave"),
    ("post", "/v1/courses/{course_id}/regenerate", (404, 409, 422), None),
    ("get", "/v1/courses/{course_id}/progress", (404,), None),
    ("put", "/v1/courses/{course_id}/progress", (400, 404, 409, 412, 413, 428), None),
    ("patch", "/v1/courses/{course_id}/progress", (400, 404, 409, 412, 413, 428), None),
    ("get", "/v1/learn/courses/{course}/topic-stats", (404, 502, 504), None),
    ("post", "/lesson-check", (404, 422), "nothing partial"),
]


@pytest.mark.parametrize(("method", "path", "statuses", "phrase"), COURSE_AND_LEARN_OPERATIONS)
def test_course_and_learn_operations_document_error_statuses_and_semantics(
    method: str, path: str, statuses: tuple[int, ...], phrase: str | None
) -> None:
    operation = _schema()["paths"][path][method]
    for status in statuses:
        description = operation["responses"][str(status)]["description"]
        # FastAPI fills a blank description with the HTTP reason phrase or "Validation Error": not documented.
        fastapi_defaults = {
            "",
            "Additional Response",
            "Validation Error",
            http.client.responses.get(status, ""),
        }
        assert description not in fastapi_defaults, (
            f"{method.upper()} {path} {status} has no described condition"
        )
    if phrase is not None:
        assert phrase in operation["description"], f"{method.upper()} {path} lacks {phrase!r}"


# (method, path, error statuses with a condition, distinctive phrase of a semantics fact)
SCAN_AND_SUMMARY_OPERATIONS: list[tuple[str, str, tuple[int, ...], str]] = [
    ("get", "/scan/classification", (404,), "a candidate with no visible topic is dropped"),
    ("post", "/scan/choice", (404, 422), "belongs to another topic"),
    ("post", "/scan/reassign", (404, 422), "Marks are not changed"),
    ("get", "/scan/overview", (404,), "404 when the topic is not visible"),
    ("post", "/summary", (413, 422), "prompt marker"),
    ("get", "/summary", (404,), "404 when none is cached"),
]


@pytest.mark.parametrize(("method", "path", "statuses", "phrase"), SCAN_AND_SUMMARY_OPERATIONS)
def test_scan_and_summary_operations_document_error_statuses_and_semantics(
    method: str, path: str, statuses: tuple[int, ...], phrase: str
) -> None:
    operation = _schema()["paths"][path][method]
    for status in statuses:
        description = operation["responses"][str(status)]["description"]
        # FastAPI fills a blank description with the HTTP reason phrase or "Validation Error": not documented.
        fastapi_defaults = {
            "",
            "Additional Response",
            "Validation Error",
            http.client.responses.get(status, ""),
        }
        assert description not in fastapi_defaults, (
            f"{method.upper()} {path} {status} has no described condition"
        )
    assert phrase in operation["description"], f"{method.upper()} {path} lacks {phrase!r}"


# (method, path, error statuses with a condition, distinctive phrase of a semantics fact or None)
AUTH_TOPICS_AND_EVENTS_OPERATIONS: list[tuple[str, str, tuple[int, ...], str | None]] = [
    ("get", "/auth/me", (401,), None),
    ("get", "/v1/oidc/extension-settings", (503,), None),
    ("post", "/topics", (422,), "private true makes it the caller's own"),
    ("post", "/topics/{topic_id}/aliases", (404,), "the caller owns"),
    ("post", "/v1/events", (404, 422), "never fails the batch"),
    ("get", "/v1/messages", (), "At most 50 per response"),
]


@pytest.mark.parametrize(
    ("method", "path", "statuses", "phrase"), AUTH_TOPICS_AND_EVENTS_OPERATIONS
)
def test_auth_topics_and_events_operations_document_error_statuses_and_semantics(
    method: str, path: str, statuses: tuple[int, ...], phrase: str | None
) -> None:
    operation = _schema()["paths"][path][method]
    for status in statuses:
        description = operation["responses"][str(status)]["description"]
        # FastAPI fills a blank description with the HTTP reason phrase or "Validation Error": not documented.
        fastapi_defaults = {
            "",
            "Additional Response",
            "Validation Error",
            http.client.responses.get(status, ""),
        }
        assert description not in fastapi_defaults, (
            f"{method.upper()} {path} {status} has no described condition"
        )
    if phrase is not None:
        assert phrase in operation["description"], f"{method.upper()} {path} lacks {phrase!r}"


# (method, path, error statuses with a condition, distinctive phrase of a semantics fact)
QUIZ_EXAMS_REVIEW_AND_MCP_OPERATIONS: list[tuple[str, str, tuple[int, ...], str]] = [
    ("get", "/quiz/mini", (), "No answer index"),
    ("get", "/quiz/sources", (), "Default hosts are seeded"),
    ("post", "/quiz/sources", (400,), "before any fetch"),
    ("post", "/quiz/sources/{source_id}/trust", (404,), "is not the caller's"),
    ("post", "/quiz/sources/{source_id}/revoke", (404,), "removed."),
    ("post", "/quiz/answer", (404, 422), "moves the concept from New to Learning only"),
    ("post", "/exams/import", (413, 422), "changes no mark"),
    ("post", "/exams/{result_id}/confirm", (404, 409), "correct ones are marked Known"),
    ("post", "/exams/{result_id}/dismiss", (404, 409), "Marks are unchanged"),
    ("get", "/v1/review/tree", (422,), "new, learning and known counts"),
    ("get", "/v1/review/concepts", (422,), "A bad sort or order gives 422"),
    ("post", "/mcp", (401, 403), "no reply is due"),
]


@pytest.mark.parametrize(
    ("method", "path", "statuses", "phrase"), QUIZ_EXAMS_REVIEW_AND_MCP_OPERATIONS
)
def test_quiz_exams_review_and_mcp_operations_document_error_statuses_and_semantics(
    method: str, path: str, statuses: tuple[int, ...], phrase: str
) -> None:
    operation = _schema()["paths"][path][method]
    for status in statuses:
        description = operation["responses"][str(status)]["description"]
        # FastAPI fills a blank description with the HTTP reason phrase or "Validation Error": not documented.
        fastapi_defaults = {
            "",
            "Additional Response",
            "Validation Error",
            http.client.responses.get(status, ""),
        }
        assert description not in fastapi_defaults, (
            f"{method.upper()} {path} {status} has no described condition"
        )
    assert phrase in operation["description"], f"{method.upper()} {path} lacks {phrase!r}"
    # The mcp guide row claims a scope no code checks: the description must not repeat it.
    assert "scope" not in operation["description"], f"{method.upper()} {path} claims a scope"


# (method, path, error statuses with a condition, distinctive phrase of a semantics fact or None)
JOURNAL_USAGE_HEALTH_AND_JOKES_OPERATIONS: list[tuple[str, str, tuple[int, ...], str | None]] = [
    ("get", "/v1/journal", (422,), "newest first"),
    ("post", "/usage", (422,), None),
    ("get", "/usage", (), "Zeros and an empty addon list"),
    ("get", "/v1/health/deep", (503,), None),
    ("get", "/jokes/next", (404,), "queues a refill"),
    ("get", "/jokes/sources", (), "in list order"),
]


@pytest.mark.parametrize(
    ("method", "path", "statuses", "phrase"), JOURNAL_USAGE_HEALTH_AND_JOKES_OPERATIONS
)
def test_journal_usage_health_and_jokes_operations_document_error_statuses_and_semantics(
    method: str, path: str, statuses: tuple[int, ...], phrase: str | None
) -> None:
    operation = _schema()["paths"][path][method]
    for status in statuses:
        description = operation["responses"][str(status)]["description"]
        # FastAPI fills a blank description with the HTTP reason phrase or "Validation Error": not documented.
        fastapi_defaults = {
            "",
            "Additional Response",
            "Validation Error",
            http.client.responses.get(status, ""),
        }
        assert description not in fastapi_defaults, (
            f"{method.upper()} {path} {status} has no described condition"
        )
    if phrase is not None:
        assert phrase in operation["description"], f"{method.upper()} {path} lacks {phrase!r}"


# (method, path, error statuses with a condition, distinctive phrase of a semantics fact)
READER_IMPORT_OPERATIONS: list[tuple[str, str, tuple[int, ...], str]] = [
    ("post", "/reader/documents", (400, 409, 413, 415), "Nothing is stored on a refusal"),
    ("get", "/reader/documents/{document_id}", (404,), "404 for other users' documents"),
    ("get", "/reader/documents/{document_id}/file", (404,), "already gone"),
    ("post", "/import", (413, 422), "changes nothing"),
    (
        "post",
        "/v1/tracks/{track_id}/source-reads",
        (404, 413, 422),
        "Nothing is queued on a refusal",
    ),
]


@pytest.mark.parametrize(("method", "path", "statuses", "phrase"), READER_IMPORT_OPERATIONS)
def test_reader_and_import_operations_document_error_statuses_and_semantics(
    method: str, path: str, statuses: tuple[int, ...], phrase: str
) -> None:
    operation = _schema()["paths"][path][method]
    for status in statuses:
        description = operation["responses"][str(status)]["description"]
        # FastAPI fills a blank description with the HTTP reason phrase or "Validation Error": not documented.
        fastapi_defaults = {
            "",
            "Additional Response",
            "Validation Error",
            http.client.responses.get(status, ""),
        }
        assert description not in fastapi_defaults, (
            f"{method.upper()} {path} {status} has no described condition"
        )
    assert phrase in operation["description"], f"{method.upper()} {path} lacks {phrase!r}"
