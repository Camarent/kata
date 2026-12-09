"""The [modelhost] section keys live in kata_worker.modelhost.section, not in the scheduled provider."""

from __future__ import annotations

from pathlib import Path

from kata_worker.modelhost import section

WORKER_ROOT = Path(__file__).resolve().parents[2] / "worker" / "kata_worker"
HANDLER_COMMON = WORKER_ROOT / "handlers" / "modelhost_common.py"
LOOP = WORKER_ROOT / "loop.py"
PROVIDER_IMPORT_ANCHOR = "providers.scheduled"


def test_section_names_the_modelhost_config_keys():
    assert section.MODELHOST_SECTION == "modelhost"
    assert section.INFO_URL_KEY == "info_url"
    assert section.TIMEOUT_KEY == "capabilities_timeout_seconds"


def test_handler_common_does_not_import_from_scheduled_provider():
    assert PROVIDER_IMPORT_ANCHOR not in HANDLER_COMMON.read_text(encoding="utf-8")


def test_loop_does_not_import_from_scheduled_provider():
    assert PROVIDER_IMPORT_ANCHOR not in LOOP.read_text(encoding="utf-8")
