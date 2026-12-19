"""TypeScript text of an OpenAPI schema: the `Schemas` and `Routes` types the add-on compiles against.

typescript_text(schema) is a pure function: no file, no network. It raises UnsupportedSchemaError for
a structural keyword it does not map, so a new keyword in the server schema fails the export instead
of emitting a wrong type.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable, Mapping
from typing import Any

SCHEMA_REF_PREFIX = "#/components/schemas/"
HTTP_METHODS = ("get", "put", "post", "delete", "options", "head", "patch", "trace")
JSON_MEDIA_TYPE = "application/json"
# Response codes that count as success: the first digit, and the range key OpenAPI allows instead.
SUCCESS_CODE_PREFIX = "2"
SUCCESS_RANGE_KEY = "2XX"
# TypeScript types for an operation with no JSON body or response, and for an empty union.
VOID_TYPE = "void"
NEVER_TYPE = "never"
SCALAR_TYPES = {
    "string": "string",
    "integer": "number",
    "number": "number",
    "boolean": "boolean",
    "null": "null",
}
STRUCTURAL_KEYWORDS = frozenset(
    {
        "$ref",
        "type",
        "properties",
        "required",
        "items",
        "additionalProperties",
        "enum",
        "const",
        "anyOf",
        "oneOf",
        "allOf",
        "discriminator",
    }
)
# Keywords that do not change the TypeScript type: names, docs, defaults, formats and value bounds.
ANNOTATION_KEYWORDS = frozenset(
    {
        "title",
        "description",
        "default",
        "format",
        "examples",
        "example",
        "deprecated",
        "readOnly",
        "writeOnly",
        "minLength",
        "maxLength",
        "minItems",
        "maxItems",
        "minimum",
        "maximum",
        "exclusiveMinimum",
        "exclusiveMaximum",
        "gt",
        "ge",
        "lt",
        "le",
        "multipleOf",
        "pattern",
    }
)
# Parameter locations the emitter reads (header is read and omitted); any other would be dropped.
PARAMETER_LOCATIONS = frozenset({"path", "query", "header"})
# Structural keywords each type reads; a structural keyword outside the type's set raises.
OBJECT_KEYWORDS = frozenset({"properties", "required", "additionalProperties"})
ARRAY_KEYWORDS = frozenset({"items"})
HEADER = (
    "// Generated from the server OpenAPI schema. Do not edit by hand.\n"
    "// Regenerate with: python -m kata_core.api.openapi_export"
)
_IDENTIFIER = re.compile(r"[A-Za-z_$][A-Za-z0-9_$]*")


class UnsupportedSchemaError(ValueError):
    """A schema keyword or shape with no TypeScript mapping. The message names it and its location."""


def typescript_text(schema: Mapping[str, Any]) -> str:
    """TypeScript text of the OpenAPI document `schema`, with a trailing newline.

    `Schemas` holds every component schema, keys sorted. `Routes` holds every operation keyed by
    `"METHOD /path"`, sorted. Raises UnsupportedSchemaError on a keyword it does not map.
    """
    lines = [HEADER, "", "export interface Schemas {"]
    components = schema.get("components", {}).get("schemas", {})
    for name in sorted(components):
        lines.append(f"  {_key(name)}: {_type(components[name], f'components/schemas/{name}')};")
    lines += ["}", "", "export interface Routes {"]
    lines += [
        f"  {_route_line(key, operation, where)}" for key, operation, where in _operations(schema)
    ]
    lines += ["}", ""]
    return "\n".join(lines)


def _operations(schema: Mapping[str, Any]) -> list[tuple[str, Mapping[str, Any], str]]:
    found = []
    for path, item in schema.get("paths", {}).items():
        # A path-level parameter or $ref applies to every operation: it would be lost, so raise.
        for key in ("parameters", "$ref"):
            if key in item:
                raise UnsupportedSchemaError(
                    f"path-item key {key!r} at paths{path} has no TypeScript mapping"
                )
        for method in HTTP_METHODS:
            if method in item:
                found.append((f"{method.upper()} {path}", item[method], f"paths{path}/{method}"))
    return sorted(found, key=lambda entry: entry[0])


def _route_line(key: str, operation: Mapping[str, Any], where: str) -> str:
    params = operation.get("parameters", [])
    path = _literal_object(_param_members(params, "path", where))
    query = _literal_object(_param_members(params, "query", where))
    body = _json_type(operation.get("requestBody", {}), f"{where}/requestBody") or NEVER_TYPE
    responses = operation.get("responses", {})
    for code in responses:
        if code.upper() == SUCCESS_RANGE_KEY:
            raise UnsupportedSchemaError(
                f"response range {code!r} at {where}/responses has no TypeScript mapping"
            )
    codes = sorted(
        code for code in responses if code.isdigit() and code.startswith(SUCCESS_CODE_PREFIX)
    )
    response_types = []
    for code in codes:
        schema = _json_schema(responses[code], f"{where}/responses/{code}")
        if schema is not None:
            response_types.append(_type(schema, f"{where}/responses/{code}"))
    response = _union(response_types, VOID_TYPE)
    status = _union(codes, NEVER_TYPE)
    return f"{json.dumps(key)}: {{ path: {path}; query: {query}; body: {body}; response: {response}; status: {status}; }};"


def _param_members(params: list[Mapping[str, Any]], location: str, where: str) -> list[str]:
    members = []
    for index, param in enumerate(params):
        if "$ref" in param or "in" not in param:
            raise UnsupportedSchemaError(
                f"parameter {index} at {where}/parameters/{index} is not inline with an 'in'; "
                "a $ref parameter has no TypeScript mapping"
            )
        if param["in"] not in PARAMETER_LOCATIONS:
            raise UnsupportedSchemaError(
                f"parameter {index} at {where}/parameters/{index} is in {param['in']!r}, "
                "which has no TypeScript mapping"
            )
        if param["in"] != location:
            continue
        if "schema" not in param and "content" in param:
            raise UnsupportedSchemaError(
                f"parameter {index} at {where}/parameters/{index} uses content, not schema; "
                "no TypeScript mapping"
            )
        optional = location == "query" and not param.get("required", False)
        param_type = _type(param.get("schema", {}), f"{where}/parameters/{index}")
        members.append(_member(param["name"], optional, param_type))
    return members


def _json_type(holder: Mapping[str, Any], where: str) -> str | None:
    schema = _json_schema(holder, where)
    return None if schema is None else _type(schema, where)


def _json_schema(holder: Mapping[str, Any], where: str) -> Mapping[str, Any] | None:
    if "$ref" in holder:
        raise UnsupportedSchemaError(f"$ref at {where} has no TypeScript mapping; inline it")
    content = holder.get("content", {})
    media = content.get(JSON_MEDIA_TYPE)
    if media is None:
        # Content-less means no content at all. Other media types (text, binary, form) have no mapping.
        if content:
            raise UnsupportedSchemaError(
                f"content {sorted(content)} at {where} has no {JSON_MEDIA_TYPE} entry; "
                "no TypeScript mapping"
            )
        return None
    # A JSON entry with no schema is a body or response with no type: raise, do not emit never or void.
    if "schema" not in media:
        raise UnsupportedSchemaError(f"{JSON_MEDIA_TYPE} at {where} has no schema; no type to emit")
    schema: Mapping[str, Any] = media["schema"]
    return schema


def _type(schema: Any, where: str) -> str:
    if not isinstance(schema, Mapping):
        raise UnsupportedSchemaError(f"schema {schema!r} at {where} is not an object")
    unknown = sorted(set(schema) - STRUCTURAL_KEYWORDS - ANNOTATION_KEYWORDS)
    if unknown:
        raise UnsupportedSchemaError(f"keyword {unknown[0]!r} at {where} has no TypeScript mapping")
    if "$ref" in schema:
        _check_siblings(schema, {"$ref"}, where, "$ref")
        return _ref_type(schema["$ref"], where)
    if "allOf" in schema:
        return _all_of_type(schema, where)
    if "oneOf" in schema or "discriminator" in schema:
        _check_siblings(schema, {"oneOf", "discriminator"}, where, "oneOf")
        return _one_of_type(schema, where)
    if "anyOf" in schema:
        _check_siblings(schema, {"anyOf"}, where, "anyOf")
        return _union(
            [_type(member, f"{where}/anyOf/{i}") for i, member in enumerate(schema["anyOf"])],
            NEVER_TYPE,
        )
    if "enum" in schema:
        _check_siblings(schema, {"enum", "type"}, where, "enum")
        return _union([_literal(value, where) for value in schema["enum"]], NEVER_TYPE)
    if "const" in schema:
        _check_siblings(schema, {"const", "type"}, where, "const")
        return _literal(schema["const"], where)
    return _typed(schema, where)


def _ref_type(ref: str, where: str) -> str:
    if not ref.startswith(SCHEMA_REF_PREFIX):
        raise UnsupportedSchemaError(f"$ref {ref!r} at {where} is not a component schema")
    # RFC 6901 unescape, in this order: "~1" is "/", then "~0" is "~". Component keys are raw names.
    name = ref[len(SCHEMA_REF_PREFIX) :].replace("~1", "/").replace("~0", "~")
    return f"Schemas[{json.dumps(name)}]"


def _check_siblings(schema: Mapping[str, Any], own: set[str], where: str, keyword: str) -> None:
    # A structural key beside the branch's own key would be lost: raise, do not emit a wrong type.
    siblings = sorted(set(schema) - own - ANNOTATION_KEYWORDS)
    if siblings:
        raise UnsupportedSchemaError(
            f"keyword {siblings[0]!r} next to {keyword} at {where} has no TypeScript mapping"
        )


def _all_of_type(schema: Mapping[str, Any], where: str) -> str:
    _check_siblings(schema, {"allOf"}, where, "allOf")
    members = schema["allOf"]
    if len(members) != 1:
        raise UnsupportedSchemaError(
            f"allOf with {len(members)} members at {where}; only one member is mapped"
        )
    return _type(members[0], f"{where}/allOf/0")


def _one_of_type(schema: Mapping[str, Any], where: str) -> str:
    if "oneOf" not in schema or "discriminator" not in schema:
        raise UnsupportedSchemaError(
            f"oneOf needs a discriminator, and a discriminator needs oneOf, at {where}"
        )
    return _union(
        [_type(member, f"{where}/oneOf/{i}") for i, member in enumerate(schema["oneOf"])],
        NEVER_TYPE,
    )


def _typed(schema: Mapping[str, Any], where: str) -> str:
    kind = schema.get("type")
    if kind is None:
        if "properties" not in schema and "additionalProperties" not in schema:
            dropped = sorted(set(schema) - ANNOTATION_KEYWORDS)
            if dropped:
                raise UnsupportedSchemaError(
                    f"keyword {dropped[0]!r} at {where} needs a type; it would be dropped"
                )
            return "unknown"
        kind = "object"
    if kind == "object":
        _check_read(schema, OBJECT_KEYWORDS, kind, where)
        return _object_type(schema, where)
    if kind == "array":
        _check_read(schema, ARRAY_KEYWORDS, kind, where)
        return _array_type(schema, where)
    if isinstance(kind, str) and kind in SCALAR_TYPES:
        _check_read(schema, frozenset(), kind, where)
        return SCALAR_TYPES[kind]
    raise UnsupportedSchemaError(f"type {kind!r} at {where} has no TypeScript mapping")


def _check_read(schema: Mapping[str, Any], read: frozenset[str], kind: str, where: str) -> None:
    # A structural key the type does not read would be lost: raise, do not emit a wrong type.
    dropped = sorted((set(schema) & STRUCTURAL_KEYWORDS) - read - {"type"})
    if dropped:
        raise UnsupportedSchemaError(
            f"keyword {dropped[0]!r} at {where} is not read for type {kind!r}; it would be dropped"
        )


def _object_type(schema: Mapping[str, Any], where: str) -> str:
    properties = schema.get("properties", {})
    required = set(schema.get("required", []))
    # A required key with no property schema would be lost: raise, do not emit a looser type.
    unread = sorted(required - set(properties))
    if unread:
        raise UnsupportedSchemaError(
            f"required key {unread[0]!r} at {where} has no entry in properties; it would be dropped"
        )
    members = [
        _member(name, name not in required, _type(properties[name], f"{where}/properties/{name}"))
        for name in sorted(properties)
    ]
    extra = schema.get("additionalProperties")
    # Without additionalProperties, JSON Schema still allows any key: no members means any object.
    # A typed object with no properties and no additionalProperties: any key, unknown values.
    if not members and extra is None:
        return "Record<string, unknown>"
    # false means no extra keys: the object type gets no index signature.
    if members and isinstance(extra, Mapping):
        # TypeScript rejects a property whose type is not assignable to the index signature type.
        raise UnsupportedSchemaError(
            f"properties with schema-valued additionalProperties at {where} have no TypeScript mapping"
        )
    if extra is not None and extra is not False:
        members.append(f"[key: string]: {_extra_type(extra, where)};")
    return _literal_object(members)


def _extra_type(extra: Any, where: str) -> str:
    if extra is True:
        return "unknown"
    if isinstance(extra, Mapping):
        return _type(extra, f"{where}/additionalProperties")
    raise UnsupportedSchemaError(
        f"additionalProperties {extra!r} at {where} has no TypeScript mapping"
    )


def _array_type(schema: Mapping[str, Any], where: str) -> str:
    # An array with no items holds any element: unknown[]. Like the explicit {} and
    # additionalProperties true, it is an unknown type, not a keyword with no mapping.
    if "items" not in schema:
        return "unknown[]"
    element = _type(schema["items"], f"{where}/items")
    return f"({element})[]" if " | " in element else f"{element}[]"


def _literal(value: Any, where: str) -> str:
    if value is None or isinstance(value, (str, int, float, bool)):
        return json.dumps(value)
    raise UnsupportedSchemaError(f"enum or const value {value!r} at {where} is not a scalar")


def _member(name: str, optional: bool, member_type: str) -> str:
    return f"{_key(name)}{'?' if optional else ''}: {member_type};"


def _literal_object(members: list[str]) -> str:
    return "{ " + " ".join(members) + " }" if members else "Record<string, never>"


def _union(parts: Iterable[str], empty: str) -> str:
    return " | ".join(dict.fromkeys(parts)) or empty


def _key(name: str) -> str:
    return name if _IDENTIFIER.fullmatch(name) else json.dumps(name)
