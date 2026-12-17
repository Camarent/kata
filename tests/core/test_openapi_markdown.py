"""Unit tests for the route table renderer and the marker splice in openapi_markdown."""

import re

import pytest

from kata_core.api.openapi_markdown import BEGIN_MARKER, END_MARKER, replace_region, routes_table

_CONCEPT_BODY = {
    "content": {"application/json": {"schema": {"$ref": "#/components/schemas/Concept"}}}
}


def _schema(paths: dict[str, object]) -> dict[str, object]:
    return {"openapi": "3.1.0", "paths": paths}


def _full_schema() -> dict[str, object]:
    return _schema(
        {
            "/concepts/{id}": {
                "post": {
                    "x-kata-auth": "token",
                    "x-kata-feature": "concepts",
                    "parameters": [
                        {"name": "id", "in": "path"},
                        {"name": "limit", "in": "query"},
                        {"name": "x-req", "in": "header"},
                        {"name": "sid", "in": "cookie"},
                    ],
                    "requestBody": _CONCEPT_BODY,
                    "responses": {
                        "200": _CONCEPT_BODY,
                        "204": {"description": "gone"},
                        "404": {"description": "Not found"},
                        "422": {"description": "Validation | failed\nretry"},
                    },
                }
            }
        }
    )


def test_table_pins_text_for_full_operation() -> None:
    # Arrange
    schema = _full_schema()

    # Act
    table = routes_table(schema)

    # Assert
    assert table == "\n".join(
        [
            "| Method | Path | Auth | Feature | Params | Body | Success | Errors |",
            "| --- | --- | --- | --- | --- | --- | --- | --- |",
            "| POST | /concepts/{id} | token | concepts | id, limit, x-req | Concept "
            "| 200 Concept; 204 none | 404 Not found; 422 Validation \\| failed retry |",
        ]
    )


def test_auth_defaults_to_none_and_feature_to_empty() -> None:
    schema = _schema({"/health": {"get": {"responses": {"200": {"description": "ok"}}}}})

    table = routes_table(schema)

    assert table.splitlines()[2] == "| GET | /health | none |  | none | none | 200 none | none |"


def test_list_and_object_body_names() -> None:
    schema = _schema(
        {
            "/a": {
                "put": {
                    "requestBody": {
                        "content": {
                            "application/json": {
                                "schema": {
                                    "type": "array",
                                    "items": {"$ref": "#/components/schemas/Tag"},
                                }
                            }
                        }
                    },
                    "responses": {},
                },
                "delete": {
                    "requestBody": {
                        "content": {"application/json": {"schema": {"type": "object"}}}
                    },
                    "responses": {},
                },
            }
        }
    )

    rows = routes_table(schema).splitlines()[2:]

    assert rows == [
        "| DELETE | /a | none |  | none | object | none | none |",
        "| PUT | /a | none |  | none | list of Tag | none | none |",
    ]


def test_rows_sorted_by_path_then_method() -> None:
    schema = _schema(
        {
            "/b": {"get": {"responses": {}}},
            "/a": {"post": {"responses": {}}, "get": {"responses": {}}},
        }
    )

    rows = routes_table(schema).splitlines()[2:]

    assert [row.split(" | ")[0].lstrip("| ") for row in rows] == ["GET", "POST", "GET"]
    assert [row.split(" | ")[1] for row in rows] == ["/a", "/a", "/b"]


def test_pipe_and_newline_in_description_keep_one_row() -> None:
    table = routes_table(_full_schema())

    lines = table.splitlines()

    assert len(lines) == 3
    assert "422 Validation \\| failed retry" in lines[2]


@pytest.mark.parametrize(
    ("guide", "message"),
    [
        (
            f"intro\n{END_MARKER}\n",
            f"expected one {BEGIN_MARKER} line, found 0",
        ),
        (
            f"intro\n{BEGIN_MARKER}\nold\n",
            f"expected one {END_MARKER} line, found 0",
        ),
        (
            f"{BEGIN_MARKER}\nold\n{BEGIN_MARKER}\n{END_MARKER}\n",
            f"expected one {BEGIN_MARKER} line, found 2",
        ),
        (
            f"{BEGIN_MARKER}\nold\n{END_MARKER}\n{END_MARKER}\n",
            f"expected one {END_MARKER} line, found 2",
        ),
        (
            f"{END_MARKER}\nold\n{BEGIN_MARKER}\n",
            f"{END_MARKER} line comes before {BEGIN_MARKER} line",
        ),
    ],
    ids=["missing-begin", "missing-end", "duplicate-begin", "duplicate-end", "reversed"],
)
def test_replace_region_raises_on_bad_markers(guide: str, message: str) -> None:
    with pytest.raises(ValueError, match=re.escape(message)):
        replace_region(guide, "| table |")


def test_error_column_lists_default_and_range_keys() -> None:
    schema = _schema(
        {
            "/x": {
                "get": {
                    "responses": {
                        "200": {"description": "ok"},
                        "4XX": {"description": "client"},
                        "default": {"description": "boom"},
                    }
                }
            }
        }
    )

    row = routes_table(schema).splitlines()[2]

    assert row == "| GET | /x | none |  | none | none | 200 none | 4XX client; default boom |"


def test_ref_parameters_resolve_through_local_pointer() -> None:
    schema = _schema(
        {
            "/items/{id}": {
                "get": {
                    "parameters": [
                        {"$ref": "#/components/parameters/ItemId"},
                        {"name": "limit", "in": "query"},
                    ],
                    "responses": {},
                }
            }
        }
    )
    schema["components"] = {"parameters": {"ItemId": {"name": "id", "in": "path"}}}

    row = routes_table(schema).splitlines()[2]

    assert row.split(" | ")[4] == "id, limit"


def test_external_ref_parameter_raises() -> None:
    schema = _schema(
        {
            "/x": {
                "get": {
                    "parameters": [{"$ref": "other.yaml#/Id"}],
                    "responses": {},
                }
            }
        }
    )

    with pytest.raises(ValueError, match=re.escape("unsupported external $ref: other.yaml#/Id")):
        routes_table(schema)


def _schema_with_parameter_components(parameters: dict[str, object]) -> dict[str, object]:
    operation = {"parameters": [{"$ref": "#/components/parameters/A"}], "responses": {}}
    schema = _schema({"/x": {"get": operation}})
    schema["components"] = {"parameters": parameters}
    return schema


def test_chained_ref_parameter_resolves_to_its_name() -> None:
    schema = _schema_with_parameter_components(
        {"A": {"$ref": "#/components/parameters/B"}, "B": {"name": "id", "in": "query"}}
    )

    row = routes_table(schema).splitlines()[2]

    assert row.split(" | ")[4] == "id"


def test_circular_ref_parameter_raises() -> None:
    schema = _schema_with_parameter_components(
        {"A": {"$ref": "#/components/parameters/B"}, "B": {"$ref": "#/components/parameters/A"}}
    )

    with pytest.raises(ValueError, match=re.escape("circular $ref: #/components/parameters/A")):
        routes_table(schema)


def test_replace_region_changes_only_text_between_markers() -> None:
    guide = f"before\n{BEGIN_MARKER}\nold row\n{END_MARKER}\nafter\n"

    result = replace_region(guide, "| new |")

    assert result == f"before\n{BEGIN_MARKER}\n| new |\n{END_MARKER}\nafter\n"


def test_replace_region_is_idempotent() -> None:
    guide = f"before\n{BEGIN_MARKER}\nold\n{END_MARKER}\nafter\n"

    once = replace_region(guide, "| t |")
    twice = replace_region(once, "| t |")

    assert twice == once


def test_marker_text_inside_a_sentence_is_not_a_marker() -> None:
    guide = f"Prose says {BEGIN_MARKER} inline.\n{BEGIN_MARKER}\nold\n{END_MARKER}\n"

    result = replace_region(guide, "| t |")

    assert result == f"Prose says {BEGIN_MARKER} inline.\n{BEGIN_MARKER}\n| t |\n{END_MARKER}\n"
