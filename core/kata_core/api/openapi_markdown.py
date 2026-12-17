"""Render the generated route table of the API guide and splice it between its markers."""

from collections.abc import Mapping
from typing import Any, cast

BEGIN_MARKER = "<!-- BEGIN GENERATED: routes -->"
END_MARKER = "<!-- END GENERATED: routes -->"

_HEADER = ("Method", "Path", "Auth", "Feature", "Params", "Body", "Success", "Errors")
_HTTP_METHODS = ("get", "put", "post", "delete", "options", "head", "patch", "trace")
_PARAM_LOCATIONS = ("path", "query", "header")
_JSON = "application/json"
_NONE = "none"


def routes_table(schema: Mapping[str, Any]) -> str:
    """Return the route table as Markdown text, without a trailing newline.

    One row per operation, sorted by path then method. Auth comes from the operation
    extension x-kata-auth (absent: none), Feature from x-kata-feature (absent: empty).
    """
    lines = [_row(_HEADER), _row(("---",) * len(_HEADER))]
    for path in sorted(schema.get("paths", {})):
        item = schema["paths"][path]
        for method in sorted(m for m in item if m in _HTTP_METHODS):
            lines.append(_operation_row(method, path, item[method], schema))
    return "\n".join(lines)


def replace_region(guide: str, table: str) -> str:
    """Return the guide with the lines between the two markers replaced by the table.

    Only the text between the marker lines changes. Raises ValueError unless the guide
    has exactly one BEGIN and one END marker line, with BEGIN before END.
    """
    lines = guide.split("\n")
    begins = _marker_lines(lines, BEGIN_MARKER)
    ends = _marker_lines(lines, END_MARKER)
    if len(begins) != 1:
        raise ValueError(f"expected one {BEGIN_MARKER} line, found {len(begins)}")
    if len(ends) != 1:
        raise ValueError(f"expected one {END_MARKER} line, found {len(ends)}")
    begin, end = begins[0], ends[0]
    if end < begin:
        raise ValueError(f"{END_MARKER} line comes before {BEGIN_MARKER} line")
    return "\n".join(lines[: begin + 1] + table.split("\n") + lines[end:])


def _marker_lines(lines: list[str], marker: str) -> list[int]:
    return [index for index, line in enumerate(lines) if line.strip() == marker]


def _operation_row(method: str, path: str, op: Mapping[str, Any], root: Mapping[str, Any]) -> str:
    return _row(
        (
            method.upper(),
            path,
            op.get("x-kata-auth", _NONE),
            op.get("x-kata-feature", ""),
            _params(op, root),
            _schema_name(_json_schema(op.get("requestBody", {}))),
            _success(op),
            _errors(op),
        )
    )


def _row(cells: tuple[object, ...]) -> str:
    return "| " + " | ".join(_cell(cell) for cell in cells) + " |"


def _cell(value: object) -> str:
    """Flatten whitespace, newlines included, and escape pipes so a row stays one row."""
    return " ".join(str(value).split()).replace("|", "\\|")


def _params(op: Mapping[str, Any], root: Mapping[str, Any]) -> str:
    params = [_resolve(p, root) for p in op.get("parameters", [])]
    names = [p["name"] for p in params if p.get("in") in _PARAM_LOCATIONS]
    return ", ".join(names) or _NONE


def _resolve(node: Mapping[str, Any], root: Mapping[str, Any]) -> Mapping[str, Any]:
    """Return the object a local $ref points to, or the node itself when it has no $ref.

    Only "#/..." JSON pointers resolve. Any other $ref raises ValueError, so an unread
    parameter is never dropped without notice.
    """
    seen: set[str] = set()
    while "$ref" in node:
        ref = str(node["$ref"])
        if not ref.startswith("#/"):
            raise ValueError(f"unsupported external $ref: {ref}")
        if ref in seen:
            raise ValueError(f"circular $ref: {ref}")
        seen.add(ref)
        target: Any = root
        for segment in ref[2:].split("/"):
            target = target[segment.replace("~1", "/").replace("~0", "~")]
        node = cast(Mapping[str, Any], target)
    return node


def _success(op: Mapping[str, Any]) -> str:
    entries = [
        f"{code} {_schema_name(_json_schema(resp))}"
        for code, resp in sorted(op.get("responses", {}).items())
        if str(code).startswith("2")
    ]
    return "; ".join(entries) or _NONE


def _errors(op: Mapping[str, Any]) -> str:
    entries = [
        f"{code} {resp.get('description', '')}"
        for code, resp in sorted(op.get("responses", {}).items())
        if not str(code).startswith("2")
    ]
    return "; ".join(entries) or _NONE


def _json_schema(container: Mapping[str, Any]) -> Mapping[str, Any] | None:
    schema: Mapping[str, Any] | None = container.get("content", {}).get(_JSON, {}).get("schema")
    return schema


def _schema_name(schema: Mapping[str, Any] | None) -> str:
    if not schema:
        return _NONE
    if "$ref" in schema:
        return str(schema["$ref"]).rsplit("/", 1)[-1]
    if schema.get("type") == "array":
        return f"list of {_schema_name(schema.get('items'))}"
    if schema.get("type") == "object":
        return "object"
    return str(schema.get("type", _NONE))
