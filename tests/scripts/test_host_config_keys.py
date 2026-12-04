"""scripts/deploy/host_config_keys.py: key-set comparison of the VM host config with the template."""

from __future__ import annotations

import importlib.util
import tomllib
from pathlib import Path
from types import ModuleType

import pytest

REPO_ROOT = Path(__file__).parents[2]
SCRIPT = REPO_ROOT / "scripts" / "deploy" / "host_config_keys.py"
MISSING_PREFIX = "host-config: VM host config lacks key "
CONFIG_FILES = [REPO_ROOT / "config" / "kata.example.toml", REPO_ROOT / "deploy" / "kata.host.toml"]


def _load_script() -> ModuleType:
    spec = importlib.util.spec_from_file_location("host_config_keys", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


host_config_keys = _load_script()


@pytest.fixture
def template(tmp_path: Path) -> Path:
    path = tmp_path / "kata.host.toml"
    path.write_text(
        'name = "secret-template-value"\n[server]\nport = 8080\n[server.tls]\ncert = "/etc/kata/cert.pem"\n',
        encoding="utf-8",
    )
    return path


def _run(template: Path, vm_text: str, capsys: pytest.CaptureFixture[str]) -> tuple[int, str, str]:
    code = host_config_keys.main(template, vm_text)
    captured = capsys.readouterr()
    return code, captured.out, captured.err


def test_equal_key_sets_return_zero(template: Path, capsys: pytest.CaptureFixture[str]) -> None:
    vm_text = 'name = "a"\n[server]\nport = 1\n[server.tls]\ncert = "b"\n'

    code, out, _ = _run(template, vm_text, capsys)

    assert code == 0
    assert out == ""


def test_missing_top_level_key_is_reported(
    template: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    vm_text = '[server]\nport = 1\n[server.tls]\ncert = "b"\n'

    code, out, _ = _run(template, vm_text, capsys)

    assert code == 1
    assert out.splitlines() == [MISSING_PREFIX + "name"]


def test_missing_nested_key_is_reported_by_dotted_path(
    template: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    vm_text = 'name = "a"\n[server]\n[server.tls]\ncert = "b"\n'

    code, out, _ = _run(template, vm_text, capsys)

    assert code == 1
    assert out.splitlines() == [MISSING_PREFIX + "server.port"]


def test_whole_missing_nested_table_reports_each_leaf(
    template: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    vm_text = 'name = "a"\n[server]\nport = 1\n'

    code, out, _ = _run(template, vm_text, capsys)

    assert code == 1
    assert out.splitlines() == [MISSING_PREFIX + "server.tls.cert"]


def test_extra_vm_key_is_ignored(template: Path, capsys: pytest.CaptureFixture[str]) -> None:
    vm_text = 'name = "a"\nextra = true\n[server]\nport = 1\nhost = "x"\n[server.tls]\ncert = "b"\n'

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

    assert code == 1
    assert out.splitlines() == [MISSING_PREFIX + "server"]


def test_values_never_appear_in_output(template: Path, capsys: pytest.CaptureFixture[str]) -> None:
    vm_text = 'name = "vm-only-value"\n[server]\n[server.tls]\ncert = "b"\n'

    code, out, err = _run(template, vm_text, capsys)

    assert code == 1
    assert "secret-template-value" not in out + err
    assert "vm-only-value" not in out + err
    assert "8080" not in out + err


@pytest.mark.parametrize("config_path", CONFIG_FILES, ids=lambda path: path.name)
def test_every_routed_provider_accepts_its_task_class(config_path: Path) -> None:
    data = tomllib.loads(config_path.read_text(encoding="utf-8"))
    for task_class, chain in data["routing"].items():
        for name in chain.split(","):
            accepted = data[f"provider_{name}"]["task_classes"].split(",")
            assert task_class in accepted, (
                f"{config_path.name}: [routing] {task_class} lists provider {name}, "
                f"but [provider_{name}] task_classes lacks {task_class}"
            )
