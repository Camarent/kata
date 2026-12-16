"""Chrome's copy of the built extension, and its install over the CDP Extensions domain.

conftest.py's Chrome opener uses these: headless Chrome never answers permissions.request, and branded
Chrome 137+ ignores --load-extension, so the copy is granted its host permissions here and loaded over CDP.
"""

from __future__ import annotations

import json
import shutil
import urllib.request
from pathlib import Path
from typing import Any

import pytest

from browser.shared_browser import CDP_TIMEOUT_SECONDS, LOOPBACK_HOST_PATTERN


def _extension_with_loopback_grant(
    source: Path, target: Path, grant: bool = True, hosts: list[str] | None = None
) -> Path:
    """Copy the built extension to target with 127.0.0.1 granted as a host permission.

    Headless Chrome never answers permissions.request, so the tests grant the loopback origin in the
    manifest copy instead (a match pattern ignores the port, so any stub port is covered). With grant
    False the copy drops the loopback pattern from the built manifest's host permissions: the negative
    control for the spike (the shipped build already lists it).
    """
    shutil.copytree(source, target)
    manifest_path = target / "manifest.json"
    manifest = json.loads(manifest_path.read_text())
    if grant:
        # hosts replaces the loopback grant (the Anthropic spike grants its own API host); [] grants nothing.
        manifest["host_permissions"] = [LOOPBACK_HOST_PATTERN] if hosts is None else hosts
    else:
        manifest["host_permissions"] = [
            host for host in manifest.get("host_permissions", []) if host != LOOPBACK_HOST_PATTERN
        ]
    manifest_path.write_text(json.dumps(manifest))
    return target


def _load_chrome_extension(driver: Any, path: Path) -> None:
    """Install the unpacked extension via the browser's CDP Extensions domain; fail on an error reply."""
    import websocket

    debugger = driver.capabilities["goog:chromeOptions"]["debuggerAddress"]
    with urllib.request.urlopen(
        f"http://{debugger}/json/version", timeout=CDP_TIMEOUT_SECONDS
    ) as resp:
        ws_url = json.load(resp)["webSocketDebuggerUrl"]
    conn = websocket.create_connection(ws_url, timeout=CDP_TIMEOUT_SECONDS)
    try:
        conn.send(
            json.dumps(
                {"id": 1, "method": "Extensions.loadUnpacked", "params": {"path": str(path)}}
            )
        )
        while True:
            reply = json.loads(conn.recv())
            if reply.get("id") == 1:
                break
    finally:
        conn.close()
    if "error" in reply:
        pytest.fail(f"Extensions.loadUnpacked {path} failed: {reply['error']}")
