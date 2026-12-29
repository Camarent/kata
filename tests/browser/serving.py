"""Run a test HTTP server in a daemon thread for the length of a with-block.

serve_forever polls for shutdown every SERVE_POLL_SECONDS, so a shutdown returns in about that time
instead of the library default of 0.5 s.
"""

from __future__ import annotations

import threading
from collections.abc import Generator
from contextlib import contextmanager
from http.server import ThreadingHTTPServer

SERVE_POLL_SECONDS = 0.02


@contextmanager
def serving(server: ThreadingHTTPServer) -> Generator[ThreadingHTTPServer]:
    """Serve `server` until the block ends, then shut it down, close it and join its thread.

    The shutdown, close and join run also when the block raises.
    """
    thread = threading.Thread(
        target=server.serve_forever,
        kwargs={"poll_interval": SERVE_POLL_SECONDS},
        daemon=True,
    )
    thread.start()
    try:
        yield server
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
