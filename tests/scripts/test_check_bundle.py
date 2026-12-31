"""scripts/release/check_bundle.py: version match and no baked-in OIDC or tailnet host."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

SCRIPT = Path(__file__).parents[2] / "scripts" / "release" / "check_bundle.py"
_spec = importlib.util.spec_from_file_location("check_bundle", SCRIPT)
assert _spec and _spec.loader
check_bundle = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(check_bundle)


def _dist(tmp_path: Path, background: str = "console.log(1)", version: str = "1.2.3") -> Path:
    (tmp_path / "manifest.json").write_text(json.dumps({"version": version}), encoding="utf-8")
    (tmp_path / "background.js").write_text(background, encoding="utf-8")
    return tmp_path


def test_clean_bundle_passes(tmp_path: Path) -> None:
    assert check_bundle.bundle_problems(_dist(tmp_path), "1.2.3") == []


def test_version_mismatch_fails(tmp_path: Path) -> None:
    problems = check_bundle.bundle_problems(_dist(tmp_path), "1.2.4")
    assert problems == ["manifest version '1.2.3' is not '1.2.4'"]


def test_version_is_not_checked_when_not_given(tmp_path: Path) -> None:
    assert check_bundle.bundle_problems(_dist(tmp_path)) == []


TAILNET_SUFFIX = next(host for host in check_bundle.FORBIDDEN if host.endswith(".net"))


@pytest.mark.parametrize(
    "text", ['x="https://pocket-id.invalid"', f'x="https://web.example{TAILNET_SUFFIX}:8443"']
)
def test_placeholder_or_tailnet_host_fails(tmp_path: Path, text: str) -> None:
    problems = check_bundle.bundle_problems(_dist(tmp_path, background=text))
    assert len(problems) == 1
    assert problems[0].startswith("background.js contains ")


def test_missing_manifest_fails(tmp_path: Path) -> None:
    assert check_bundle.bundle_problems(tmp_path) == [f"{tmp_path}: no manifest.json"]


def test_main_exit_codes(tmp_path: Path) -> None:
    good = tmp_path / "good"
    good.mkdir()
    bad = tmp_path / "bad"
    bad.mkdir()
    assert check_bundle.main([str(_dist(good))]) == 0
    assert check_bundle.main([str(_dist(bad, background="pocket-id.invalid"))]) == 1


WORKFLOWS = Path(__file__).parents[2] / ".github" / "workflows"


def test_ci_packages_unsigned_zips_on_master_push_and_dispatch_only() -> None:
    text = (WORKFLOWS / "ci.yml").read_text(encoding="utf-8")
    block = text[text.index("  extension-package:") : text.index("  secrets:")]
    assert "github.event_name == 'push' || github.event_name == 'workflow_dispatch'" in block
    assert "needs: [checks, js]" in block
    assert (
        block.index("check_bundle.py") < block.index("make_zip.py") < block.index("upload-artifact")
    )
    assert "SHA256SUMS" in block
    assert "web-ext" not in block and "secrets." not in block


def test_release_checks_the_bundle_against_the_tag_before_zipping() -> None:
    text = (WORKFLOWS / "release-extension.yml").read_text(encoding="utf-8")
    check = text.index(
        'check_bundle.py extension/dist/firefox --version "${KATA_EXTENSION_VERSION}"'
    )
    assert check < text.index("make_zip.py")
