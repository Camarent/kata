"""scripts/deploy/host_config_keys.py: key-set comparison of the VM host config with the template."""

from __future__ import annotations

import functools
import importlib.util
import tomllib
from pathlib import Path
from types import ModuleType

import pytest

REPO_ROOT = Path(__file__).parents[2]
SCRIPT = REPO_ROOT / "scripts" / "deploy" / "host_config_keys.py"
MISSING_PREFIX = "host-config: VM host config lacks key "
DEFAULT_USED = ": default used"
NO_DEFAULT = ": no default"
CONFIG_FILES = [REPO_ROOT / "config" / "kata.example.toml", REPO_ROOT / "deploy" / "kata.host.toml"]


def _load_script() -> ModuleType:
    spec = importlib.util.spec_from_file_location("host_config_keys", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


host_config_keys = _load_script()

# core.host is a no-default key of the core config; name, server.port and server.tls.cert have defaults.
FULL_VM_TEXT = 'name = "a"\n[core]\nhost = "b"\n[server]\nport = 1\n[server.tls]\ncert = "b"\n'


@pytest.fixture
def template(tmp_path: Path) -> Path:
    path = tmp_path / "kata.host.toml"
    path.write_text(
        'name = "secret-template-value"\n[core]\nhost = "10.0.0.5"\n'
        '[server]\nport = 8080\n[server.tls]\ncert = "/etc/kata/cert.pem"\n',
        encoding="utf-8",
    )
    return path


def _run(template: Path, vm_text: str, capsys: pytest.CaptureFixture[str]) -> tuple[int, str, str]:
    code = host_config_keys.main(template, vm_text)
    captured = capsys.readouterr()
    return code, captured.out, captured.err


def test_equal_key_sets_return_zero(template: Path, capsys: pytest.CaptureFixture[str]) -> None:
    code, out, _ = _run(template, FULL_VM_TEXT, capsys)

    assert code == 0
    assert out == ""


def test_missing_top_level_default_key_lists_it_and_returns_zero(
    template: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    vm_text = '[core]\nhost = "a"\n[server]\nport = 1\n[server.tls]\ncert = "b"\n'

    code, out, _ = _run(template, vm_text, capsys)

    assert code == 0
    assert out.splitlines() == [MISSING_PREFIX + "name" + DEFAULT_USED]


def test_missing_nested_default_key_is_listed_by_dotted_path(
    template: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    vm_text = 'name = "a"\n[core]\nhost = "a"\n[server]\n[server.tls]\ncert = "b"\n'

    code, out, _ = _run(template, vm_text, capsys)

    assert code == 0
    assert out.splitlines() == [MISSING_PREFIX + "server.port" + DEFAULT_USED]


def test_whole_missing_nested_table_lists_each_leaf(
    template: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    vm_text = 'name = "a"\n[core]\nhost = "a"\n[server]\nport = 1\n'

    code, out, _ = _run(template, vm_text, capsys)

    assert code == 0
    assert out.splitlines() == [MISSING_PREFIX + "server.tls.cert" + DEFAULT_USED]


def test_missing_no_default_key_returns_one(
    template: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    vm_text = 'name = "a"\n[server]\nport = 1\n[server.tls]\ncert = "b"\n'

    code, out, _ = _run(template, vm_text, capsys)

    assert code == 1
    assert out.splitlines() == [MISSING_PREFIX + "core.host" + NO_DEFAULT]


def test_mixed_missing_keys_list_both_and_return_one(
    template: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    vm_text = '[server]\nport = 1\n[server.tls]\ncert = "b"\n'

    code, out, _ = _run(template, vm_text, capsys)

    assert code == 1
    assert out.splitlines() == [
        MISSING_PREFIX + "core.host" + NO_DEFAULT,
        MISSING_PREFIX + "name" + DEFAULT_USED,
    ]


def test_missing_key_under_optional_section_has_default(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    models_template = tmp_path / "template.toml"
    models_template.write_text('[models]\nmodel_name = "x"\n', encoding="utf-8")

    code, out, _ = _run(models_template, "name = 1\n", capsys)

    assert code == 0
    assert out.splitlines() == [MISSING_PREFIX + "models.model_name" + DEFAULT_USED]


def test_extra_vm_key_is_ignored(template: Path, capsys: pytest.CaptureFixture[str]) -> None:
    vm_text = (
        'name = "a"\nextra = true\n[core]\nhost = "b"\nport = 9\n'
        '[server]\nport = 1\nhost = "x"\n[server.tls]\ncert = "b"\n'
    )

    code, out, _ = _run(template, vm_text, capsys)

    assert code == 0
    assert out == ""


def test_invalid_vm_toml_returns_two(template: Path, capsys: pytest.CaptureFixture[str]) -> None:
    code, out, err = _run(template, "name = = broken\n", capsys)

    assert code == 2
    assert out == ""
    assert "VM host config is not valid TOML" in err


def test_invalid_template_toml_returns_two(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    bad = tmp_path / "template.toml"
    bad.write_text("[server\n", encoding="utf-8")

    code, out, err = _run(bad, 'name = "a"\n', capsys)

    assert code == 2
    assert out == ""
    assert "cannot read template" in err


@pytest.mark.parametrize(
    "broken_source",
    [
        "import _kata_no_such_module_for_test\n",
        "value = _kata_undefined_name_for_test\n",
    ],
    ids=["import-error", "name-error"],
)
def test_broken_core_config_returns_two_not_one(
    template: Path,
    broken_source: str,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    broken = tmp_path / "core" / "kata_core" / "config.py"
    broken.parent.mkdir(parents=True)
    broken.write_text(broken_source, encoding="utf-8")
    # A fresh cache, so the real core config stays cached for the other tests.
    uncached = host_config_keys._core_config.__wrapped__
    monkeypatch.setattr(host_config_keys, "_core_config_path", lambda: broken)
    monkeypatch.setattr(host_config_keys, "_core_config", functools.cache(uncached))

    code, out, err = _run(template, FULL_VM_TEXT, capsys)

    assert code == 2
    assert out == ""
    assert "cannot load core config defaults" in err


def test_non_utf8_template_returns_two(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    bad = tmp_path / "template.toml"
    bad.write_bytes(b'name = "\xff"\n')

    code, out, err = _run(bad, 'name = "a"\n', capsys)

    assert code == 2
    assert out == ""
    assert "cannot read template" in err


def test_empty_template_table_must_exist_in_vm(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    empty = tmp_path / "template.toml"
    empty.write_text("[server]\n", encoding="utf-8")

    code, out, _ = _run(empty, "name = 1\n", capsys)

    assert code == 0
    assert out.splitlines() == [MISSING_PREFIX + "server" + DEFAULT_USED]


def test_values_never_appear_in_output(template: Path, capsys: pytest.CaptureFixture[str]) -> None:
    vm_text = 'name = "vm-only-value"\n[core]\nhost = "vm-only-value"\n[server]\n[server.tls]\ncert = "b"\n'

    code, out, err = _run(template, vm_text, capsys)

    assert code == 0
    assert "secret-template-value" not in out + err
    assert "vm-only-value" not in out + err
    assert "8080" not in out + err


@pytest.mark.parametrize("config_path", CONFIG_FILES, ids=lambda path: path.name)
def test_no_config_file_has_the_removed_targets_section(config_path: Path) -> None:
    data = tomllib.loads(config_path.read_text(encoding="utf-8"))
    assert "targets" not in data, config_path.name
