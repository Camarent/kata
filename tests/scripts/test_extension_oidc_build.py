"""The extension build takes the Pocket ID authority and client id from the environment."""

from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).parents[2]
BUILD_MJS = REPO_ROOT / "extension" / "build" / "build.mjs"
AUTHORITY_ENV = "KATA_EXTENSION_OIDC_AUTHORITY"
CLIENT_ID_ENV = "KATA_EXTENSION_OIDC_CLIENT_ID"


def _resolve(env: dict[str, str]) -> subprocess.CompletedProcess[str]:
    """Run the real `resolveOidcDefines` from extension/build/build.mjs under node.

    The module runs the build when imported, so only the OIDC constants and the function are
    copied into a temp module; the copy is the source text, not a re-implementation.
    """
    source = BUILD_MJS.read_text(encoding="utf-8")
    start = source.index("const OIDC_AUTHORITY_ENV")
    end = source.index("\n}\n", source.index("export function resolveOidcDefines(")) + len("\n}\n")
    with tempfile.TemporaryDirectory(prefix="kata-oidc-resolve-") as name:
        module = Path(name) / "resolve.mjs"
        module.write_text(source[start:end], encoding="utf-8")
        script = (
            "const [file, env] = process.argv.slice(1);"
            "const { resolveOidcDefines } = await import(file);"
            "console.log(JSON.stringify(resolveOidcDefines(JSON.parse(env))));"
        )
        return subprocess.run(
            [shutil.which("node") or "node", "--input-type=module", "-e", script,
             module.as_uri(), json.dumps(env)],
            capture_output=True, text=True, check=False,
        )


def test_no_variable_leaves_the_placeholders() -> None:
    result = _resolve({})
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == {}


def test_variables_become_define_entries() -> None:
    result = _resolve({AUTHORITY_ENV: "https://idp.example:8443", CLIENT_ID_ENV: " abc-123 "})
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == {
        "__KATA_OIDC_AUTHORITY__": '"https://idp.example:8443"',
        "__KATA_OIDC_CLIENT_ID__": '"abc-123"',
    }


@pytest.mark.parametrize(
    "value",
    ["http://idp.example", "https://idp.example/", "idp.example", "", "https://idp example"],
    ids=["http", "trailing-slash", "no-scheme", "empty", "space"],
)
def test_bad_authority_fails_the_build(value: str) -> None:
    result = _resolve({AUTHORITY_ENV: value})
    assert result.returncode != 0
    assert AUTHORITY_ENV in result.stderr


def test_empty_client_id_fails_the_build() -> None:
    result = _resolve({CLIENT_ID_ENV: "  "})
    assert result.returncode != 0
    assert CLIENT_ID_ENV in result.stderr
