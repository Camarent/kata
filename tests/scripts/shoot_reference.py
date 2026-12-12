"""Shoot the Kata Prototype screens for the design-conformance audit.

    python3 -I tests/scripts/shoot_reference.py <design-conformance folder> [screen id ...]

Without screen ids, every id in the screen inventory is taken. An id counts as in the prototype
only when a line of the prototype app.js starts a screen entry for it. Any other id is not shot:
its existing PNGs move to reference/wrong-view/ and MISSING.md gets a line for it.

Each shot is written as reference/<id>-<scheme>-<width>.png with headless Chrome. A shot that
fails is written to MISSING.md with the reason. The run exits 1 when a shot fails.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
INVENTORY = REPO_ROOT / "extension/tests/fixtures/screen-inventory.json"
PROTOTYPE_RELATIVE = "m25-ui-impl/feedback/prototype"
WRONG_VIEW = "wrong-view"
CHROME = "google-chrome"
SCHEMES = ("light", "dark")
WIDTHS = (390, 1280)
HEIGHT = 844
CHROME_TIMEOUT_S = 120
# Floating card screens: the dev toolbar and the screen list push the card below the fold,
# so these ids are shot with the chrome hidden and the page filling the window.
BARE_IDS = frozenset({"pin", "pin-collapsed"})
# The browser bar sits above #vp, so #vp takes the rest of the window (flex: 1). A fixed 100vh on
# #vp would push its bottom-anchored float below the 844 px fold.
BARE_CSS = (
    "#dev, #drawer, #panel { display: none !important; }"
    " .shell, #stage { width: 100vw; height: 100vh; max-width: none; padding: 0; gap: 0; }"
    " .browser { display: flex; flex-direction: column; flex: none; width: 100%; height: 100%;"
    " max-width: none; }"
    " #vp { flex: 1; min-height: 0; height: auto; }"
)

WRAPPER = """<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<link rel="stylesheet" href="{proto}/styles.css"><style>{extra_css}</style></head>
<body>
<div id="dev" class="dev" role="toolbar" aria-label="Prototype controls"></div>
<div class="shell">
  <aside id="drawer" class="drawer" aria-label="Screen list"></aside>
  <main id="stage" class="stage" data-width="wide">
    <section class="browser" aria-label="Sample page">
      <div class="browser-bar"><span class="dots" aria-hidden="true"><span></span><span></span><span></span></span><span class="urlbar" id="urlText"></span></div>
      <div id="vp" class="viewport">
        <div id="pageHost"></div><div id="floatHost" class="float"></div>
        <div id="ovHost" style="position:absolute;inset:0;z-index:30;pointer-events:none"></div>
      </div>
    </section>
    <aside id="panel" class="panel" aria-label="kata panel"></aside>
  </main>
</div>
<div id="popHost" style="position:fixed;inset:0;z-index:80;pointer-events:none"></div>
<div id="toast" class="toast" role="status" hidden></div>
<div id="live" class="sr" aria-live="polite"></div>
<script src="{proto}/state.js"></script>
<script src="{proto}/app.js"></script>
<script>
  KATA.S.ui.theme = "{theme}";
  var wanted = location.hash;
  KATA.jump(wanted.replace(/^#\\//, "") || "scan-results");
  wanted === "#/pin-collapsed" && (KATA.ACT["pin|Collapse pin"](), document.activeElement.blur());
</script>
</body></html>
"""


def in_prototype(app_js: str, screen_id: str) -> bool:
    """Return True when app.js has a screen entry line for screen_id."""
    return (
        re.search(rf'^\s*"{re.escape(screen_id)}": \{{surface:', app_js, re.MULTILINE) is not None
    )


def write_wrappers(scratch: Path, proto: Path) -> dict[tuple[str, bool], Path]:
    """One wrapper per scheme and per chrome setting; the theme is set before the screen opens."""
    out: dict[tuple[str, bool], Path] = {}
    for scheme in SCHEMES:
        for bare in (False, True):
            path = scratch / f"wrapper-{scheme}-{'bare' if bare else 'chrome'}.html"
            extra_css = BARE_CSS if bare else ""
            text = WRAPPER.format(proto=proto.as_uri(), theme=scheme, extra_css=extra_css)
            path.write_text(text, encoding="utf-8")
            out[(scheme, bare)] = path
    return out


def shoot(wrapper: Path, screen_id: str, png: Path, width: int) -> str:
    """Return '' on success, else the reason the PNG was not written."""
    cmd = [
        CHROME,
        "--headless",
        "--no-sandbox",
        "--disable-gpu",
        "--hide-scrollbars",
        f"--window-size={width},{HEIGHT}",
        "--virtual-time-budget=3000",
        f"--screenshot={png}",
        f"{wrapper.as_uri()}#/{screen_id}",
    ]
    png.unlink(missing_ok=True)
    try:
        done = subprocess.run(
            cmd, capture_output=True, text=True, timeout=CHROME_TIMEOUT_S, check=False
        )
    except subprocess.TimeoutExpired:
        return f"chrome timed out after {CHROME_TIMEOUT_S} s"
    if done.returncode != 0 or not png.is_file() or png.stat().st_size == 0:
        return f"chrome exit {done.returncode}: {done.stderr.strip()[:200]}"
    return ""


def move_unlisted_shots(out: Path, screen_id: str) -> None:
    """Move the PNGs of an id outside the prototype to reference/wrong-view/ (moved, not deleted)."""
    wrong = out / WRONG_VIEW
    for scheme in SCHEMES:
        for width in WIDTHS:
            src = out / f"{screen_id}-{scheme}-{width}.png"
            if src.is_file():
                wrong.mkdir(exist_ok=True)
                src.replace(wrong / src.name)


def screen_id_of_line(line: str) -> str | None:
    """Return the screen id of a MISSING.md list line, or None for any other line."""
    if not line.startswith("- "):
        return None
    name = line[2:].split(":", 1)[0]
    match = re.fullmatch(r"(.+?)(?:-(?:light|dark)-(?:390|1280)\.png)?", name)
    return match.group(1) if match else None


def write_missing(path: Path, run_ids: set[str], new_lines: list[str]) -> None:
    """Rewrite MISSING.md: keep list lines of ids outside this run, then add this run's lines."""
    kept: list[str] = []
    if path.is_file():
        for line in path.read_text(encoding="utf-8").splitlines():
            if screen_id_of_line(line) is not None and screen_id_of_line(line) not in run_ids:
                kept.append(line)
    lines = ["# Missing reference shots", "", *kept, *new_lines, ""]
    path.write_text("\n".join(lines), encoding="utf-8")


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Shoot the Kata Prototype screens for the design audit."
    )
    parser.add_argument("conform", type=Path, help="design-conformance folder")
    parser.add_argument("screens", nargs="*", help="screen ids to shoot (default: the inventory)")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    conform = args.conform.resolve()
    proto = conform.parent / PROTOTYPE_RELATIVE
    out = conform / "reference"
    out.mkdir(parents=True, exist_ok=True)
    inventory_ids = [entry["id"] for entry in json.loads(INVENTORY.read_text(encoding="utf-8"))]
    run_ids = args.screens or inventory_ids
    app_js = (proto / "app.js").read_text(encoding="utf-8")

    shot_ids = [screen_id for screen_id in run_ids if in_prototype(app_js, screen_id)]
    new_lines: list[str] = []
    for screen_id in run_ids:
        if screen_id not in shot_ids:
            move_unlisted_shots(out, screen_id)
            new_lines.append(
                f"- {screen_id}: not in the prototype; compare with the inventory text"
            )

    failed = 0
    with tempfile.TemporaryDirectory() as scratch:
        wrappers = write_wrappers(Path(scratch), proto)
        for screen_id in shot_ids:
            for scheme in SCHEMES:
                for width in WIDTHS:
                    png = out / f"{screen_id}-{scheme}-{width}.png"
                    wrapper = wrappers[(scheme, screen_id in BARE_IDS)]
                    reason = shoot(wrapper, screen_id, png, width)
                    if reason:
                        failed += 1
                        new_lines.append(f"- {png.name}: {reason}")
    write_missing(out / "MISSING.md", set(run_ids), new_lines)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
