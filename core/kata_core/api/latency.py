"""ASGI middleware: one log line per request with method, route template, status and timings.

The line never carries the raw path, a query string, ids or a body: only the route template
(for example "/v1/users/{user_id}"), so a log reader cannot see which user a request named.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Awaitable, Callable, MutableMapping
from typing import Any

from fastapi import FastAPI

logger = logging.getLogger(__name__)

UNMATCHED_ROUTE = "unmatched"
# wait_ms: no relay or worker wait hook exists yet, so every request logs 0.
NO_WAIT_MS = 0

Scope = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[MutableMapping[str, Any]]]
Send = Callable[[MutableMapping[str, Any]], Awaitable[None]]
ASGIApp = Callable[[Scope, Receive, Send], Awaitable[None]]


class LatencyLogMiddleware:
    """Wraps the app and logs one line per HTTP request after the response is sent."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = time.monotonic()
        status = 500

        async def send_and_record(message: MutableMapping[str, Any]) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = int(message["status"])
            await send(message)

        try:
            await self.app(scope, receive, send_and_record)
        finally:
            server_ms = (time.monotonic() - started) * 1000
            route = scope.get("route")
            template = route.path if route is not None else UNMATCHED_ROUTE
            logger.info(
                "request method=%s route=%s status=%d server_ms=%.1f wait_ms=%d",
                scope["method"],
                template,
                status,
                server_ms,
                NO_WAIT_MS,
            )


def mount_latency_log(app: FastAPI) -> None:
    """Add the latency log middleware to the app factory's app."""
    app.add_middleware(LatencyLogMiddleware)
