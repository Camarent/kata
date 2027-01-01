"""Checks the JS audit gates: check-all.sh runs madge and knip through the baseline gate, and the
tracked baseline files exist and name only paths that the gate can read."""

import json
import shutil
import stat
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "dev" / "check-all.sh"
TOOLS = ROOT / "extension" / "tools-js"


def _entries(path):
    return [
        line.strip()
        for line in path.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.strip().startswith("#")
    ]


def test_check_all_runs_madge_and_knip_through_the_baseline_gate():
    text = SCRIPT.read_text(encoding="utf-8")
    assert "step madge-circular node extension/tools-js/baseline-gate.mjs madge" in text
    assert "step knip-files node extension/tools-js/baseline-gate.mjs knip" in text
    assert "madge --circular" not in text


def test_knip_baseline_lists_only_existing_extension_files():
    entries = _entries(TOOLS / "knip-baseline.txt")
    for entry in entries:
        assert (ROOT / "extension" / entry).is_file(), entry


def _unjustified_entries(text):
    # An entry is justified when the line directly above it is a comment line.
    lines = text.splitlines()
    unjustified = []
    for index, line in enumerate(lines):
        entry = line.strip()
        if not entry or entry.startswith("#"):
            continue
        above = lines[index - 1].strip() if index > 0 else ""
        if not above.startswith("#"):
            unjustified.append(entry)
    return unjustified


def test_knip_baseline_entries_are_justified():
    text = (TOOLS / "knip-baseline.txt").read_text(encoding="utf-8")
    assert _unjustified_entries(text) == []
    assert "localModel" not in text
    # exactly the two unmounted goals-daily-guidance modules; any other entry fails
    assert sorted(_entries(TOOLS / "knip-baseline.txt")) == ["src/firstRun.ts", "src/weeklyPace.ts"]


def test_unjustified_entry_check_reports_entry_with_blank_line_above():
    decoy = "# reason\n\nsrc/ui/panel/unmounted.tsx\n"
    assert _unjustified_entries(decoy) == ["src/ui/panel/unmounted.tsx"]


def test_baseline_files_merge_with_union():
    attributes = (ROOT / ".gitattributes").read_text(encoding="utf-8").splitlines()
    for baseline in ("knip-baseline.txt", "madge-baseline.txt"):
        assert f"extension/tools-js/{baseline} merge=union" in attributes


FAKE_KNIP = """#!/usr/bin/env node
process.stdout.write(JSON.stringify({ issues: [{ file: "src/a.ts" }] }));
"""


def _run_gate_with_baseline(baseline_text):
    # A copy of the gate in a scratch tree, with a fake knip that reports only src/a.ts.
    with tempfile.TemporaryDirectory() as scratch:
        tools = Path(scratch) / "extension" / "tools-js"
        bin_dir = tools / "node_modules" / ".bin"
        bin_dir.mkdir(parents=True)
        shutil.copy(TOOLS / "baseline-gate.mjs", tools / "baseline-gate.mjs")
        (tools / "knip-baseline.txt").write_text(baseline_text, encoding="utf-8")
        fake = bin_dir / "knip"
        fake.write_text(FAKE_KNIP, encoding="utf-8")
        fake.chmod(fake.stat().st_mode | stat.S_IXUSR)
        return subprocess.run(
            ["node", str(tools / "baseline-gate.mjs"), "knip"],
            capture_output=True,
            text=True,
            check=False,
        )


def test_baseline_gate_passes_with_an_extra_or_duplicate_baseline_line():
    run = _run_gate_with_baseline("src/a.ts\nsrc/a.ts\nsrc/extra.ts\n")
    assert run.returncode == 0, run.stdout + run.stderr
    assert "1 finding(s), all in knip-baseline.txt" in run.stdout


def test_baseline_gate_fails_on_a_finding_missing_from_the_baseline():
    run = _run_gate_with_baseline("src/extra.ts\n")
    assert run.returncode == 1, run.stdout + run.stderr
    assert "NEW finding not in knip-baseline.txt: src/a.ts" in run.stdout


def test_madge_baseline_has_no_entries_with_skip_type_imports_on():
    assert _entries(TOOLS / "madge-baseline.txt") == []
    config = json.loads((TOOLS / ".madgerc").read_text(encoding="utf-8"))
    assert config["detectiveOptions"]["ts"]["skipTypeImports"] is True
