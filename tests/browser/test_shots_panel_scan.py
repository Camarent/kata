"""Panel screenshots: sign-in, home, scan states, scan results, settings and the local model states.

Each case opens one panel screen in one browser, at one window size and one colour scheme, then saves it
through browser.shots.shoot as <screen>-<scheme>-<browser>-<width>.png. The screen list, sizes and schemes
come from shot_screens.json (the same file scripts/dev/shots-report.py reads). Without KATA_BROWSER_SHOTS_DIR
the shoot call writes nothing. Nothing here reaches beyond 127.0.0.1 (the stub core, the fake model, the lesson page).
"""

from __future__ import annotations

import os
import socket
from collections.abc import Callable, Generator
from contextlib import AbstractContextManager, contextmanager
from typing import Any

import pytest

from browser.fake_local_model import MODEL_NAME, fake_local_model
from browser.panel_page import (
    PANEL_WAIT_SECONDS,
    click_retrying_stale,
    force_scheme,
    new_tab_keeping_scheme,
    open_panel,
    page_matches_scheme,
    panel_url,
)
from browser.signed_in import SEED_SCRIPT, grant_host_permission, seed_session
from browser.stub_core import (
    GRAPH_CLAIM_ANSWER,
    GRAPH_CLAIM_SOURCE,
    JOB_FAILED,
    claim_page,
    graph_routes,
    scan_job_routes,
    stub_core,
)
from browser.waits import wait_text, wait_until
from tests.browser.shots import SHOTS_DIR_ENV, load_shot_plan, set_viewport, shoot

LOOPBACK = "127.0.0.1"
LESSON_PATH = "/lesson.html"
# Storage key of the local model settings (extension/src/localModel.ts LOCAL_MODEL_KEY).
LOCAL_MODEL_KEY = "kata.localModel"
TABS_SELECTOR = "nav.tabs"
SETTINGS_TAB_SELECTOR = ".panel-head wa-button.open-settings"
ADDRESS_SELECTOR = ".local-model-address"
CHECK_SELECTOR = ".local-model-check"
STATUS_SELECTOR = ".local-model-status"
SCAN_BUTTON_SELECTOR = "section.scan-results button.scan-page"
SCAN_LABEL = "pan"
SCANNING_TEXT = "Scanning"
OFFLINE_PROBE_TEXT = "Answers: no. local model server is offline"
ANSWERING_TEXT = f"Answers: yes (model {MODEL_NAME})"
# The connection detail text of a core that does not answer its health probe (extension/src/ui/strings.ts TEXT_CONN_DETAIL).
SERVER_DOWN_TEXT = "Server down"
SCAN_GRAPH_POINT_SELECTOR = "section.scan-results li.graph-point"
SCAN_FAILED_CHUNK_SELECTOR = ".scan-failed-chunk"
CONNIND_SELECTOR = "span.connind"
SETTINGS_HOME_SELECTOR = "section.settings-home"
SETTINGS_OPEN_MODELS_SELECTOR = "section.settings-home wa-button.open-models"
SETTINGS_ROW_SELECTOR = "section.settings-home li.settings-row"
# The failure copy of a scan job that stored no reason: the no-engine line and the local_unreachable copy
# (extension/src/ui/strings.ts SCAN_STATUS_COPY.noEngine and FAILURE_PENDING_COPY.local_unreachable).
NO_ENGINE_MESSAGE = (
    "No model available. Set up a local model or a cloud model under Cloud models in Settings."
)
SERVER_DOWN_MESSAGE = "The PC worker could not be reached."
# The graph view text of a scanned page with no graph point: it must be absent once the graph is drawn.
NO_GRAPH_TEXT = "Scan a page to see its concepts."


def _done_routes(concept_state: str) -> dict[str, Any]:
    # The core answers the chunk index as the block id; the cached classification names the topic (its
    # label is the row label), and each finished extract job carries the chunk's blocks (chunk 0 here).
    concept = {
        "word": "pan",
        "conceptId": 7,
        "label": SCAN_LABEL,
        "definition": "a cooking pan",
        "state": concept_state,
        "candidates": [],
    }
    return {
        "/scan/classification": {
            "area_id": 1,
            "topic_id": 1,
            "area": "cooking",
            "topic": SCAN_LABEL,
            "candidates": [],
        },
        "/jobs": {"id": 1},
        "/jobs/1": {
            "status": "done",
            "output": {"blocks": [{"blockId": 0, "concepts": [concept]}]},
        },
        # The graph view of the scanned page: one claim point, so the view shows "According to".
        **graph_routes([], claim_page(GRAPH_CLAIM_SOURCE), 0, {}),
    }


# The stub core answers every block with one job: the status decides the scan state.
STUB_ROUTES_DONE = _done_routes("new")
STUB_ROUTES_RUNNING = {"/jobs": {"id": 1}, "/jobs/1": {"status": "running"}}
STUB_ROUTES_FAILED = {"/jobs": {"id": 1}, "/jobs/1": {"status": "failed"}}
STUB_ROUTES_KNOWN = _done_routes("known")
# Failed jobs that differ only in the error the core gives: no reason, no engine, server unreachable.
STUB_ROUTES_FAILED_NOREASON = {"/jobs": {"id": 1}, "/jobs/1": {"status": "failed", "error": ""}}
# The stored error code is output.error: JobFailed in conceptScanJobs.ts reads it from the job output.
STUB_ROUTES_FAILED_NO_ENGINE = {
    "/jobs": {"id": 1},
    "/jobs/1": {"status": "failed", "output": {"error": "no_engine"}},
}
STUB_ROUTES_FAILED_SERVER_DOWN = {
    "/jobs": {"id": 1},
    "/jobs/1": {"status": "failed", "output": {"error": "local_unreachable"}},
}
# A done scan whose second chunk failed: the 3-chunk page of the quality flow, chunk 1 fails at once.
PARTIAL_PAGE_PATH = "/scan_quality.html"
PARTIAL_WORDS = ("Heat", "memory", "disk")
PARTIAL_CLASSIFY = {
    "areaId": 1,
    "topicId": 1,
    "area": "physics",
    "topic": "Virtual machines",
    "candidates": [],
    "picks": [0, 1, 2],
}


def _partial_chunk(chunk: int, _attempt: int) -> Any:
    if chunk == 1:
        return JOB_FAILED
    concept = {
        "word": PARTIAL_WORDS[chunk],
        "conceptId": 7 + chunk,
        "label": PARTIAL_WORDS[chunk].capitalize(),
        "definition": f"what {PARTIAL_WORDS[chunk]} means",
        "state": "new",
        "candidates": [],
    }
    return {"blocks": [{"blockId": chunk, "concepts": [concept]}]}


# Makes the lesson tab active (the background scans the active tab), then clicks the Scan page button.
# The last argument of execute_async_script is the callback.
ACTIVATE_LESSON_AND_SCAN = (
    """
const done = arguments[arguments.length - 1];
const lessonPath = arguments[0];
(async () => {
  const tabs = await chrome.tabs.query({});
  const lesson = tabs.find((tab) => tab.url && tab.url.endsWith(lessonPath));
  if (!lesson) throw new Error("lesson tab not found");
  await chrome.tabs.update(lesson.id, { active: true });
  document.querySelector("__SCAN_BUTTON__").click();
  return true;
})().then(() => done({ ok: true }), (err) => done({ error: String(err) }));
"""
).replace("__SCAN_BUTTON__", SCAN_BUTTON_SELECTOR)


def _closed_port() -> int:
    """A loopback port with nothing listening: bind, read the port, close before the test uses it."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind((LOOPBACK, 0))
        return int(sock.getsockname()[1])


def _port_of(base: str) -> int:
    return int(base.rsplit(":", 1)[1])


def _local_settings(port: int) -> dict[str, Any]:
    return {
        "scheme": "http",
        "host": LOOPBACK,
        "port": port,
    }


def _wait_until(driver: Any, script: str, *args: Any) -> None:
    """Wait for a JS script (with arguments) to return a truthy value; the script form of browser.waits.wait_until."""
    wait_until(driver, PANEL_WAIT_SECONDS, lambda d: d.execute_script(script, *args))


def _open_signed_in(
    driver: Any,
    browser_name: str,
    core_base: str,
    local_settings: dict[str, Any] | None = None,
    granted: list[str] | None = None,
) -> None:
    """Load the panel, seed the local model settings and the session, grant the origins, then open the panel."""
    open_panel(driver, browser_name)
    if local_settings is not None:
        reply = driver.execute_async_script(SEED_SCRIPT, LOCAL_MODEL_KEY, local_settings)
        assert reply == {"ok": True}, reply
    seed_session(driver, core_base)
    for base in [core_base, *(granted or [])]:
        grant_host_permission(driver, base)
    driver.get(panel_url(browser_name))
    _wait_until(driver, f"return !!document.querySelector('{TABS_SELECTOR}')")


def _open_settings_tab(driver: Any) -> None:
    # The header Settings button opens the settings home; the local model form is on the Models page.
    click_retrying_stale(driver, SETTINGS_TAB_SELECTOR)
    _wait_until(driver, f"return !!document.querySelector('{SETTINGS_HOME_SELECTOR}')")
    # The settings home redraws once the study profile loads and stales a button found before.
    click_retrying_stale(driver, SETTINGS_OPEN_MODELS_SELECTOR)
    _wait_until(driver, f"return !!document.querySelector('{ADDRESS_SELECTOR}')")


@contextmanager
def _scan_screen(
    driver: Any,
    browser_name: str,
    page_server: str,
    routes: dict[str, Any],
    ready_text: str | None,
    lesson_path: str = LESSON_PATH,
    bodies: list[str] | None = None,
    job_poll: str = "/jobs/1",
) -> Generator[None]:
    """Signed-in panel with one scan started from the lesson tab; yields once the scan state is drawn.

    The job poll is the signal that the scan ran: the stub records it. A ready_text waits for that text in
    the page; None waits for the scanning text to clear (the failed job ends the scan without a status line).
    The panel tab keeps the colour scheme of the lesson tab (new_tab_keeping_scheme).
    """
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    received: list[str] = []
    driver.get(f"{page_server}{lesson_path}")
    new_tab_keeping_scheme(driver, browser_name)
    open_panel(driver, browser_name)
    with stub_core(routes, received, bodies=bodies) as core_base:
        seed_session(driver, core_base)
        grant_host_permission(driver, core_base)
        driver.get(panel_url(browser_name))
        _wait_until(driver, f"return !!document.querySelector('{SCAN_BUTTON_SELECTOR}')")
        reply = driver.execute_async_script(ACTIVATE_LESSON_AND_SCAN, lesson_path)
        assert not (isinstance(reply, dict) and "error" in reply), reply
        webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS).until(
            lambda _d: any(request.endswith(job_poll) for request in received)
        )
        # The status line sits outside the scan section, so the text is read from the whole page.
        if ready_text is None:
            _wait_until(
                driver, "return !document.body.textContent.includes(arguments[0]);", SCANNING_TEXT
            )
        else:
            wait_text(driver, "body", ready_text)
        yield


@contextmanager
def _signin(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    open_panel(driver, browser_name)
    yield


@contextmanager
def _home(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    with stub_core({}) as core_base:
        _open_signed_in(driver, browser_name, core_base)
        yield


@contextmanager
def _settings(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    with stub_core({}) as core_base:
        _open_signed_in(driver, browser_name, core_base)
        _open_settings_tab(driver)
        yield


@contextmanager
def _settings_home(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    """The settings home only: the header Settings button, then wait for its rows. No subpage is opened."""
    with stub_core({}) as core_base:
        _open_signed_in(driver, browser_name, core_base)
        driver.find_element("css selector", SETTINGS_TAB_SELECTOR).click()
        _wait_until(
            driver, f"return !!document.querySelector('{SETTINGS_ROW_SELECTOR}')"
        )
        yield


@contextmanager
def _local_model_ok(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    with fake_local_model() as model_base, stub_core({}) as core_base:
        _open_signed_in(
            driver,
            browser_name,
            core_base,
            local_settings=_local_settings(_port_of(model_base)),
            granted=[model_base],
        )
        _open_settings_tab(driver)
        click_retrying_stale(driver, CHECK_SELECTOR)
        wait_text(driver, STATUS_SELECTOR, ANSWERING_TEXT)
        yield


@contextmanager
def _local_model_failed(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    port = _closed_port()
    with stub_core({}) as core_base:
        _open_signed_in(
            driver,
            browser_name,
            core_base,
            local_settings=_local_settings(port),
            granted=[f"http://{LOOPBACK}:{port}"],
        )
        _open_settings_tab(driver)
        click_retrying_stale(driver, CHECK_SELECTOR)
        wait_text(driver, STATUS_SELECTOR, OFFLINE_PROBE_TEXT)
        yield


@contextmanager
def _server_down(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    # The session points at a loopback port with nothing listening: the link probe fails and the panel shows the server down.
    port = _closed_port()
    _open_signed_in(driver, browser_name, f"http://{LOOPBACK}:{port}")
    # The header shows the server state as the connection dot's label (aria-label, title), not as visible text.
    _wait_until(
        driver,
        f"const dot = document.querySelector('{CONNIND_SELECTOR}'); "
        "return !!dot && dot.getAttribute('aria-label') === arguments[0];",
        SERVER_DOWN_TEXT,
    )
    yield


@contextmanager
def _scan_running(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    with _scan_screen(driver, browser_name, page_server, STUB_ROUTES_RUNNING, SCANNING_TEXT):
        yield


@contextmanager
def _scan_done(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    with _scan_screen(driver, browser_name, page_server, STUB_ROUTES_DONE, GRAPH_CLAIM_ANSWER):
        yield


@contextmanager
def _scan_failed(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    with _scan_screen(driver, browser_name, page_server, STUB_ROUTES_FAILED, None):
        yield


@contextmanager
def _scan_idle(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    # The panel with no scan started: the scan button is there and no status line is drawn.
    with stub_core({}) as core_base:
        _open_signed_in(driver, browser_name, core_base)
        _wait_until(driver, f"return !!document.querySelector('{SCAN_BUTTON_SELECTOR}')")
        yield


@contextmanager
def _scan_failed_noreason(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    with _scan_screen(driver, browser_name, page_server, STUB_ROUTES_FAILED_NOREASON, None):
        yield


@contextmanager
def _scan_failed_no_engine(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    with _scan_screen(
        driver, browser_name, page_server, STUB_ROUTES_FAILED_NO_ENGINE, NO_ENGINE_MESSAGE
    ):
        yield


@contextmanager
def _scan_failed_server_down(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    with _scan_screen(
        driver, browser_name, page_server, STUB_ROUTES_FAILED_SERVER_DOWN, SERVER_DOWN_MESSAGE
    ):
        yield


@contextmanager
def _scan_done_partial(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    bodies: list[str] = []
    # The panel queues graph parts for the whole page whatever chunks failed, and reads the stored graph.
    routes = {
        **scan_job_routes(bodies, PARTIAL_CLASSIFY, _partial_chunk),
        **graph_routes([], claim_page(GRAPH_CLAIM_SOURCE), 0, {}),
    }
    with _scan_screen(
        driver,
        browser_name,
        page_server,
        routes,
        None,
        lesson_path=PARTIAL_PAGE_PATH,
        bodies=bodies,
        job_poll="/jobs/3",
    ):
        _wait_until(
            driver,
            "return !!document.querySelector(arguments[0]) && !!document.querySelector(arguments[1])"
            " && !document.body.textContent.includes(arguments[2]);",
            SCAN_FAILED_CHUNK_SELECTOR,
            SCAN_GRAPH_POINT_SELECTOR,
            SCANNING_TEXT,
        )
        body_text = driver.execute_script("return document.body.textContent;")
        assert NO_GRAPH_TEXT not in body_text, f"{NO_GRAPH_TEXT!r} shown beside the graph point"
        yield


@contextmanager
def _results(driver: Any, browser_name: str, page_server: str) -> Generator[None]:
    # A known concept draws no row any more: the graph view's claim point is what the results screen shows.
    with _scan_screen(driver, browser_name, page_server, STUB_ROUTES_KNOWN, GRAPH_CLAIM_ANSWER):
        yield


# One setup per screen id in shot_screens.json; a screen id without a setup is not shot here.
SCREEN_SETUPS: dict[str, Callable[[Any, str, str], AbstractContextManager[None]]] = {
    "signin": _signin,
    "home": _home,
    "scan-idle": _scan_idle,
    "scan-running": _scan_running,
    "scan-done": _scan_done,
    "scan-done-partial": _scan_done_partial,
    "scan-failed": _scan_failed,
    "scan-failed-noreason": _scan_failed_noreason,
    "scan-failed-no-engine": _scan_failed_no_engine,
    "scan-failed-server-down": _scan_failed_server_down,
    "results": _results,
    "settings": _settings,
    "settings-home": _settings_home,
    "local-model-ok": _local_model_ok,
    "local-model-failed": _local_model_failed,
    "server-down": _server_down,
}
SHOT_PLAN = load_shot_plan()
_MISSING_SCREENS = sorted(set(SCREEN_SETUPS) - set(SHOT_PLAN.screens))
# A panel screen with a setup but no entry in shot_screens.json must fail here, not vanish from the run (shots-report expects it too).
assert not _MISSING_SCREENS, f"shot_screens.json lacks panel screens: {', '.join(_MISSING_SCREENS)}"
PANEL_SCREENS = [screen for screen in SHOT_PLAN.screens if screen in SCREEN_SETUPS]


def test_server_down_screen_has_a_setup() -> None:
    # Without this, dropping the server-down entry from SCREEN_SETUPS shoots nothing and no test fails.
    assert "server-down" in PANEL_SCREENS


@pytest.mark.parametrize("color_scheme", SHOT_PLAN.schemes, indirect=True)
@pytest.mark.parametrize("size", SHOT_PLAN.sizes, ids=lambda size: f"{size[0]}x{size[1]}")
@pytest.mark.parametrize("screen", PANEL_SCREENS)
def test_panel_screen_shot(
    browser_name: str,
    color_scheme: str,
    size: tuple[int, int],
    screen: str,
    driver: Any,
    page_server: str,
) -> None:
    width, height = size
    force_scheme(driver, browser_name, color_scheme)
    set_viewport(driver, width, height)
    with SCREEN_SETUPS[screen](driver, browser_name, page_server):
        assert page_matches_scheme(driver, color_scheme), (
            f"{browser_name} page does not report prefers-color-scheme: {color_scheme}"
        )
        saved = shoot(driver, f"{screen}-{color_scheme}", browser_name, width)
    if os.environ.get(SHOTS_DIR_ENV):
        assert saved is not None and saved.is_file(), f"no shot written for {screen}-{color_scheme}"
    else:
        assert saved is None, "shoot wrote a file although the shots directory is unset"
