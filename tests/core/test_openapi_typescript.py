"""TypeScript emitter: one test per schema construct, the keyword guard and the real server schema."""

from __future__ import annotations

import re
from typing import Any

import pytest

from kata_core.api.app import create_app
from kata_core.api.openapi_typescript import UnsupportedSchemaError, typescript_text
from kata_core.config import Config

PROBE = "Probe"
PROBE_PREFIX = f"  {PROBE}: "


def _probe_type(probe: dict[str, Any]) -> str:
    """Type text the emitter gives the component `Probe`: the line between its name and `;`."""
    text = typescript_text({"openapi": "3.1.0", "components": {"schemas": {PROBE: probe}}})
    line = next(line for line in text.splitlines() if line.startswith(PROBE_PREFIX))
    return line[len(PROBE_PREFIX) : -1]


def _document(paths: dict[str, Any]) -> dict[str, Any]:
    return {"openapi": "3.1.0", "paths": paths}


def _route_text(operation: dict[str, Any]) -> str:
    text = typescript_text(_document({"/items/{id}": {"post": operation}}))
    return next(
        line.strip() for line in text.splitlines() if line.strip().startswith('"POST /items/{id}"')
    )


def test_object_marks_unrequired_properties_optional():
    probe = {
        "type": "object",
        "properties": {"a": {"type": "string"}, "b": {"type": "integer"}},
        "required": ["a"],
    }

    assert _probe_type(probe) == "{ a: string; b?: number; }"


@pytest.mark.parametrize(
    ("probe", "key"),
    [
        (
            {"type": "object", "properties": {"a": {"type": "string"}}, "required": ["a", "b"]},
            "b",
        ),
        ({"type": "object", "required": ["a"]}, "a"),
    ],
    ids=["with-properties", "without-properties"],
)
def test_required_key_without_property_schema_raises_named_error(probe: dict[str, Any], key: str):
    pattern = rf"required key '{key}' at components/schemas/{PROBE} has no entry in properties"
    with pytest.raises(UnsupportedSchemaError, match=pattern):
        _probe_type(probe)


def test_array_of_boolean_items():
    assert _probe_type({"type": "array", "items": {"type": "boolean"}}) == "boolean[]"


def test_array_without_items_is_unknown_list():
    assert _probe_type({"type": "array"}) == "unknown[]"


@pytest.mark.parametrize(
    ("json_type", "expected"),
    [
        ("string", "string"),
        ("integer", "number"),
        ("number", "number"),
        ("boolean", "boolean"),
        ("null", "null"),
    ],
    ids=["string", "integer", "number", "boolean", "null"],
)
def test_scalar_type_maps_to_typescript(json_type: str, expected: str):
    assert _probe_type({"type": json_type}) == expected


def test_enum_is_union_of_literals():
    assert _probe_type({"enum": ["a", 1, None]}) == '"a" | 1 | null'


def test_const_is_literal():
    assert _probe_type({"const": "x"}) == '"x"'


def test_any_of_with_null_is_nullable_union():
    probe = {"anyOf": [{"type": "string"}, {"type": "null"}]}

    assert _probe_type(probe) == "string | null"


def test_ref_points_into_schemas():
    assert _probe_type({"$ref": "#/components/schemas/Other"}) == 'Schemas["Other"]'


def test_additional_properties_schema_is_index_signature():
    probe = {"type": "object", "additionalProperties": {"type": "string"}}

    assert _probe_type(probe) == "{ [key: string]: string; }"


def test_additional_properties_false_adds_no_index_signature():
    probe = {
        "type": "object",
        "properties": {"a": {"type": "string"}},
        "additionalProperties": False,
    }

    assert _probe_type(probe) == "{ a?: string; }"


def test_additional_properties_true_is_unknown_index_signature():
    probe = {"type": "object", "additionalProperties": True}

    assert _probe_type(probe) == "{ [key: string]: unknown; }"


def test_all_of_one_ref_is_that_ref():
    assert _probe_type({"allOf": [{"$ref": "#/components/schemas/Other"}]}) == 'Schemas["Other"]'


def test_discriminator_one_of_is_union_of_refs():
    probe = {
        "oneOf": [{"$ref": "#/components/schemas/A"}, {"$ref": "#/components/schemas/B"}],
        "discriminator": {"propertyName": "kind"},
    }

    assert _probe_type(probe) == 'Schemas["A"] | Schemas["B"]'


def test_explicit_empty_schema_is_unknown():
    assert _probe_type({}) == "unknown"


def test_schema_keys_sorted_and_quoted_when_not_identifiers():
    text = typescript_text({"openapi": "3.1.0", "components": {"schemas": {"b-x": {}, "a": {}}}})

    assert text.index("  a: unknown;") < text.index('  "b-x": unknown;')


def test_operation_lists_path_query_body_response_and_status():
    operation = {
        "parameters": [
            {"name": "id", "in": "path", "required": True, "schema": {"type": "integer"}},
            {"name": "q", "in": "query", "required": False, "schema": {"type": "string"}},
            {"name": "trace", "in": "header", "required": False, "schema": {"type": "string"}},
        ],
        "requestBody": {"content": {"application/json": {"schema": {"type": "boolean"}}}},
        "responses": {
            "200": {"content": {"application/json": {"schema": {"type": "string"}}}},
            "204": {"description": "none"},
        },
    }

    assert _route_text(operation) == (
        '"POST /items/{id}": { path: { id: number; }; query: { q?: string; }; body: boolean; '
        "response: string; status: 200 | 204; };"
    )


def test_operation_with_only_contentless_success_is_void():
    operation = {"responses": {"204": {"description": "none"}}}

    assert _route_text(operation) == (
        '"POST /items/{id}": { path: Record<string, never>; query: Record<string, never>; '
        "body: never; response: void; status: 204; };"
    )


def test_typed_object_without_properties_is_any_key_record():
    assert _probe_type({"type": "object"}) == "Record<string, unknown>"


def test_object_with_additional_properties_false_and_no_properties_is_empty_record():
    assert _probe_type({"type": "object", "additionalProperties": False}) == "Record<string, never>"


def test_response_range_key_raises_named_error():
    operation = {
        "responses": {"2XX": {"content": {"application/json": {"schema": {"type": "string"}}}}}
    }

    with pytest.raises(UnsupportedSchemaError, match=r"'2XX'.*responses"):
        _route_text(operation)


@pytest.mark.parametrize(
    ("probe", "pattern"),
    [
        ({"not": {"type": "string"}}, r"not.*components/schemas/Probe"),
        (
            {"type": "object", "patternProperties": {"^a": {}}},
            r"patternProperties.*components/schemas/Probe",
        ),
        (
            {"type": "array", "prefixItems": [{"type": "string"}]},
            r"prefixItems.*components/schemas/Probe",
        ),
        ({"oneOf": [{"type": "string"}, {"type": "number"}]}, r"oneOf.*components/schemas/Probe"),
        (
            {"allOf": [{"$ref": "#/components/schemas/A"}, {"$ref": "#/components/schemas/B"}]},
            r"allOf.*components/schemas/Probe",
        ),
        ({"type": "foo"}, r"'foo'.*components/schemas/Probe"),
    ],
    ids=[
        "not",
        "patternProperties",
        "prefixItems",
        "one-of-no-discriminator",
        "all-of-two",
        "unknown-type",
    ],
)
def test_structural_keyword_without_mapping_raises_named_error(probe: dict[str, Any], pattern: str):
    with pytest.raises(UnsupportedSchemaError, match=pattern):
        _probe_type(probe)


@pytest.mark.parametrize(
    ("operation", "pattern"),
    [
        ({"parameters": [{"$ref": "#/components/parameters/Id"}]}, r"parameters/0"),
        ({"parameters": [{"name": "id"}]}, r"parameters/0"),
        ({"parameters": [{"name": "c", "in": "cookie"}]}, r"parameters/0 is in 'cookie'"),
        (
            {
                "parameters": [
                    {
                        "name": "id",
                        "in": "path",
                        "required": True,
                        "content": {"application/json": {"schema": {"type": "integer"}}},
                    }
                ]
            },
            r"parameters/0 uses content, not schema",
        ),
        ({"requestBody": {"$ref": "#/components/requestBodies/Item"}}, r"\$ref.*requestBody"),
        ({"responses": {"200": {"$ref": "#/components/responses/Item"}}}, r"\$ref.*responses/200"),
    ],
    ids=[
        "ref-parameter",
        "parameter-without-in",
        "cookie-parameter",
        "parameter-content-not-schema",
        "ref-request-body",
        "ref-response",
    ],
)
def test_unread_operation_part_raises_named_error(operation: dict[str, Any], pattern: str):
    with pytest.raises(UnsupportedSchemaError, match=pattern):
        _route_text(operation)


@pytest.mark.parametrize(
    ("item", "pattern"),
    [
        (
            {
                "parameters": [
                    {"name": "id", "in": "path", "required": True, "schema": {"type": "integer"}}
                ]
            },
            r"'parameters'.*paths/items/\{id\}",
        ),
        ({"$ref": "#/components/pathItems/Item"}, r"'\$ref'.*paths/items/\{id\}"),
    ],
    ids=["path-level-parameters", "path-item-ref"],
)
def test_path_item_part_that_would_be_dropped_raises_named_error(
    item: dict[str, Any], pattern: str
):
    with pytest.raises(UnsupportedSchemaError, match=pattern):
        typescript_text(_document({"/items/{id}": {**item, "post": {}}}))


@pytest.mark.parametrize(
    ("operation", "pattern"),
    [
        ({"requestBody": {"content": {"application/json": {}}}}, r"application/json.*requestBody"),
        (
            {"responses": {"200": {"content": {"application/json": {}}}}},
            r"application/json.*responses/200",
        ),
    ],
    ids=["request-body-without-schema", "response-without-schema"],
)
def test_json_media_type_without_schema_raises_named_error(operation: dict[str, Any], pattern: str):
    with pytest.raises(UnsupportedSchemaError, match=pattern):
        _route_text(operation)


@pytest.mark.parametrize(
    ("probe", "keyword"),
    [
        ({"items": {"type": "string"}}, "items"),
        ({"required": ["a"]}, "required"),
        (
            {
                "allOf": [{"$ref": "#/components/schemas/Other"}],
                "properties": {"x": {"type": "string"}},
            },
            "properties",
        ),
    ],
    ids=["items-without-type", "required-without-type", "all-of-with-sibling"],
)
def test_structural_keyword_that_would_be_dropped_raises_named_error(
    probe: dict[str, Any], keyword: str
):
    with pytest.raises(UnsupportedSchemaError, match=rf"{keyword}.*components/schemas/Probe"):
        _probe_type(probe)


@pytest.mark.parametrize(
    ("probe", "keyword"),
    [
        (
            {
                "$ref": "#/components/schemas/Base",
                "properties": {"x": {"type": "string"}},
            },
            "properties",
        ),
        (
            {
                "anyOf": [{"type": "string"}, {"type": "null"}],
                "properties": {"x": {"type": "string"}},
            },
            "properties",
        ),
        (
            {
                "oneOf": [{"$ref": "#/components/schemas/A"}],
                "discriminator": {"propertyName": "kind"},
                "additionalProperties": {"type": "string"},
            },
            "additionalProperties",
        ),
    ],
    ids=["ref-with-properties", "any-of-with-properties", "one-of-with-additional-properties"],
)
def test_structural_sibling_of_ref_any_of_or_one_of_raises_named_error(
    probe: dict[str, Any], keyword: str
):
    with pytest.raises(UnsupportedSchemaError, match=rf"{keyword}.*components/schemas/Probe"):
        _probe_type(probe)


@pytest.mark.parametrize(
    ("probe", "keyword"),
    [
        ({"enum": ["a"], "properties": {"x": {"type": "string"}}}, "properties"),
        ({"const": "a", "items": {"type": "string"}}, "items"),
    ],
    ids=["enum-with-properties", "const-with-items"],
)
def test_structural_sibling_of_enum_or_const_raises_named_error(
    probe: dict[str, Any], keyword: str
):
    with pytest.raises(UnsupportedSchemaError, match=rf"{keyword}.*components/schemas/Probe"):
        _probe_type(probe)


@pytest.mark.parametrize(
    ("probe", "keyword"),
    [
        ({"type": "string", "items": {"type": "integer"}}, "items"),
        ({"type": "string", "required": ["a"]}, "required"),
        ({"type": "string", "properties": {"x": {"type": "string"}}}, "properties"),
        (
            {"type": "array", "items": {"type": "string"}, "properties": {"x": {"type": "string"}}},
            "properties",
        ),
        ({"type": "array", "items": {"type": "string"}, "required": ["x"]}, "required"),
        (
            {"type": "array", "items": {"type": "string"}, "additionalProperties": True},
            "additionalProperties",
        ),
    ],
    ids=[
        "string-with-items",
        "string-with-required",
        "string-with-properties",
        "array-with-properties",
        "array-with-required",
        "array-with-additional-properties",
    ],
)
def test_structural_key_the_type_does_not_read_raises_named_error(
    probe: dict[str, Any], keyword: str
):
    with pytest.raises(UnsupportedSchemaError, match=rf"'{keyword}'.*components/schemas/Probe"):
        _probe_type(probe)


@pytest.mark.parametrize(
    ("operation", "pattern"),
    [
        (
            {"responses": {"200": {"content": {"text/plain": {"schema": {"type": "string"}}}}}},
            r"text/plain.*responses/200",
        ),
        (
            {"requestBody": {"content": {"multipart/form-data": {"schema": {"type": "object"}}}}},
            r"multipart/form-data.*requestBody",
        ),
    ],
    ids=["response-text-plain", "request-multipart"],
)
def test_non_json_media_type_raises_named_error(operation: dict[str, Any], pattern: str):
    with pytest.raises(UnsupportedSchemaError, match=pattern):
        _route_text(operation)


def test_component_name_with_slash_is_referenced_by_json_pointer_escape():
    text = typescript_text(
        {
            "openapi": "3.1.0",
            "components": {
                "schemas": {"a/b": {"type": "string"}, PROBE: {"$ref": "#/components/schemas/a~1b"}}
            },
        }
    )

    assert '  "a/b": string;' in text.splitlines()
    assert f'{PROBE_PREFIX}Schemas["a/b"];' in text.splitlines()


def test_properties_with_schema_additional_properties_raises_named_error():
    probe = {
        "type": "object",
        "properties": {"a": {"type": "number"}},
        "additionalProperties": {"type": "string"},
    }

    with pytest.raises(
        UnsupportedSchemaError, match=r"additionalProperties.*components/schemas/Probe"
    ):
        _probe_type(probe)


def test_schema_key_with_trailing_newline_is_quoted():
    text = typescript_text({"openapi": "3.1.0", "components": {"schemas": {"a\n": {}}}})

    assert '  "a\\n": unknown;' in text


@pytest.mark.parametrize(
    ("keyword", "value"),
    [
        ("title", "T"),
        ("description", "d"),
        ("default", "x"),
        ("format", "date-time"),
        ("examples", ["a"]),
        ("minLength", 1),
        ("maxLength", 3),
        ("minItems", 1),
        ("maxItems", 2),
        ("minimum", 0),
        ("maximum", 9),
        ("exclusiveMinimum", 0),
        ("exclusiveMaximum", 10),
        ("multipleOf", 2),
        ("pattern", "^a$"),
    ],
)
def test_annotation_keyword_is_ignored(keyword: str, value: Any):
    assert _probe_type({"type": "string", keyword: value}) == "string"


def test_real_server_schema_emits_and_is_stable():
    schema = create_app(Config(sections={})).openapi()

    first = typescript_text(schema)
    second = typescript_text(schema)

    assert first == second
    assert re.search(r"^export interface Routes \{$", first, re.MULTILINE)
    assert re.search(r'^  "GET /', first, re.MULTILINE)
