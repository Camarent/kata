"""HTTP client for the learn platform: topic stats, course source publish, build status, delete.

Every URL, path, scope, client id and timeout comes from the `[learn_api]` section of the config.
Topic stats use the `topic_stats_scope` token; publish calls use the `publish_scope` token and
`publish_client_id` (or `client_id` when that is empty). Tokens come from a `TokenSource` that the
caller builds per (client id, scope); this module never reads or logs a token or a secret.

The learn course id sent to the platform is `course_prefix` + the kata course name.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from typing import Any
from urllib.parse import quote

import httpx

from kata_core.config import Config
from kata_core.learn.credentials import TokenError, TokenSource, TokenUnavailable, checked_endpoint

log = logging.getLogger(__name__)

SECTION = "learn_api"
_TOKEN_SOURCES_ATTR = "_learn_token_sources"
# A course bundle can be up to bundle_max_files files of bundle_max_file_bytes each: too big for http_timeout_seconds.
SOURCE_PUT_TIMEOUT_SECONDS = 60.0
_attach_lock = threading.Lock()


class LearnError(Exception):
    """Base of every learn platform failure. Messages never carry a token or a secret."""


class Misconfigured(LearnError):
    """The integration is off, or the platform rejected our credentials (HTTP 401)."""


class NotFound(LearnError):
    """The platform has no such resource (HTTP 404)."""


class UpstreamError(LearnError):
    """The platform answered with an error status."""

    def __init__(self, status: int) -> None:
        super().__init__(f"learn platform returned HTTP {status}")
        self.status = status


class BundleRejected(LearnError):
    """The platform refused the course bundle or request (HTTP 400, 413 or 422). Fix it; do not retry as is."""

    def __init__(self, status: int, code: str) -> None:
        super().__init__(f"learn platform rejected the bundle (HTTP {status}): {code}")
        self.status = status
        self.code = code


class NetworkError(LearnError):
    """The platform could not be reached or did not answer in time."""


# Statuses the platform uses for a bundle or request it refuses; each carries an `error` code.
_BUNDLE_REJECTED = frozenset({400, 413, 422})


TokenSourceFactory = Callable[[str, str], TokenSource]


class TokenSources:
    """One TokenSource per (client id, scope) for one Config object, so tokens are cached and reused.

    Thread-safe: concurrent calls for the same key get the same TokenSource and build it once.
    """

    def __init__(self, cfg: Config) -> None:
        self._cfg = cfg
        self._resource = str(cfg.get(SECTION, "resource"))
        self._audience = str(cfg.get(SECTION, "audience"))
        self._lock = threading.Lock()
        self._made: dict[tuple[str, str], TokenSource] = {}

    def __call__(self, client_id: str, scope: str) -> TokenSource:
        with self._lock:
            key = (client_id, scope)
            source = self._made.get(key)
            if source is None:
                source = TokenSource(
                    self._cfg, client_id, scope, self._resource, audience=self._audience
                )
                self._made[key] = source
            return source


def token_sources(cfg: Config) -> TokenSources:
    """The TokenSource cache of this Config object; created on first use and kept on the object."""
    with _attach_lock:
        cache = getattr(cfg, _TOKEN_SOURCES_ATTR, None)
        if cache is None:
            cache = TokenSources(cfg)
            # Config is a frozen dataclass: set the cache past its __setattr__ guard.
            object.__setattr__(cfg, _TOKEN_SOURCES_ATTR, cache)
        return cache


class LearnClient:
    """Calls the learn platform. `token_source(client_id, scope)` returns the TokenSource to use."""

    def __init__(self, cfg: Config, token_source: TokenSourceFactory) -> None:
        self._cfg = cfg
        self._token_source = token_source
        self._base_url = str(cfg.get(SECTION, "base_url")).rstrip("/")
        self._timeout = float(cfg.get(SECTION, "http_timeout_seconds"))
        self._prefix = str(cfg.get(SECTION, "course_prefix"))
        self._http = httpx.Client()

    def __enter__(self) -> LearnClient:
        return self

    def __exit__(self, *exc_info: object) -> None:
        self.close()

    def close(self) -> None:
        """Close the shared HTTP connection pool. Call it when the client is no longer used."""
        self._http.close()

    def disabled(self) -> bool:
        """True when `learn_api.base_url` is empty: the learn integration is off."""
        return not self._base_url

    def topic_stats(self, course: str, sub: str) -> Any:
        """GET the topic stats of one learner in one course."""
        path = self._course_path("topic_stats_path", self.learn_id(course))
        return self._call("GET", path, scope_key="topic_stats_scope", params={"user": sub})

    def put_source(self, course: str, owner_sub: str, body: dict[str, Any]) -> str:
        """PUT the course bundle (`{"files": {...}}`) with its owner; return the build id the platform starts."""
        path = self._course_path("source_path", self.learn_id(course))
        reply = self._call(
            "PUT",
            path,
            scope_key="publish_scope",
            publish=True,
            params={"owner": owner_sub},
            json={"files": body},
            timeout=SOURCE_PUT_TIMEOUT_SECONDS,
        )
        build_id = reply.get("build_id") if isinstance(reply, dict) else None
        if not isinstance(build_id, str) or not build_id:
            raise UpstreamError(200)
        return build_id

    def get_build(self, course: str) -> dict[str, Any]:
        """GET the build status of one course: a dict with state, error and updated_at."""
        path = self._course_path("build_path", self.learn_id(course))
        reply = self._call("GET", path, scope_key="publish_scope", publish=True)
        if not isinstance(reply, dict):
            raise UpstreamError(200)
        return reply

    def delete_course(self, course: str) -> None:
        """DELETE the course on the platform, under the id this client builds from `course`."""
        self.delete_learn_course(self.learn_id(course))

    def delete_learn_course(self, learn_id: str) -> None:
        """DELETE the course with this exact learn-platform id (no prefix added)."""
        path = self._course_path("course_path", learn_id)
        self._call("DELETE", path, scope_key="publish_scope", publish=True)

    def learn_id(self, course: str) -> str:
        """The learn-platform id of kata course `course`: `course_prefix` + the kata id."""
        return self._prefix + course

    def _course_path(self, key: str, learn_id: str) -> str:
        """The path template `key` with `{course}` replaced by the url-quoted learn id."""
        return self._cfg_str(key).format(course=quote(learn_id, safe=""))

    def _cfg_str(self, key: str) -> str:
        return str(self._cfg.get(SECTION, key))

    def _call(
        self,
        method: str,
        path: str,
        *,
        scope_key: str,
        publish: bool = False,
        params: dict[str, str] | None = None,
        json: dict[str, Any] | None = None,
        timeout: float | None = None,
    ) -> Any:
        if self.disabled():
            raise Misconfigured("learn integration is off: learn_api.base_url is empty")
        try:
            checked_endpoint(self._base_url, "learn_api.base_url")
        except TokenError as exc:
            raise Misconfigured(str(exc)) from exc
        scope = str(self._cfg.get(SECTION, scope_key))
        source = self._token_source(self._client_id(publish), scope)
        url = self._base_url + path
        limit = self._timeout if timeout is None else timeout
        response = self._send(method, path, url, source, params, json, limit)
        if response.status_code == 401:
            # The cached token was rejected (rotated or revoked): drop it and retry once with a new one.
            source.forget()
            response = self._send(method, path, url, source, params, json, limit)
        return self._reply(method, path, response)

    def _send(
        self,
        method: str,
        path: str,
        url: str,
        source: TokenSource,
        params: dict[str, str] | None,
        json: dict[str, Any] | None,
        timeout: float,
    ) -> httpx.Response:
        token = self._token(source, method, path)
        headers = {"Authorization": f"Bearer {token}"}
        try:
            return self._http.request(
                method, url, headers=headers, params=params, json=json, timeout=timeout
            )
        except httpx.HTTPError as exc:
            log.warning("learn %s %s: network error %s", method, path, type(exc).__name__)
            raise NetworkError(f"learn platform unreachable: {type(exc).__name__}") from exc

    def _token(self, source: TokenSource, method: str, path: str) -> str:
        try:
            return source.get()
        except TokenUnavailable as exc:
            log.warning("learn %s %s: token endpoint unavailable", method, path)
            raise NetworkError(f"learn token endpoint unavailable: {exc}") from exc
        except TokenError as exc:
            raise Misconfigured(str(exc)) from exc

    def _client_id(self, publish: bool) -> str:
        if publish:
            publish_id = str(self._cfg.get(SECTION, "publish_client_id"))
            if publish_id:
                return publish_id
        return str(self._cfg.get(SECTION, "client_id"))

    def _reply(self, method: str, path: str, response: httpx.Response) -> Any:
        status = response.status_code
        if status < 400:
            if not response.content:
                return None
            try:
                return response.json()
            except ValueError as exc:
                raise UpstreamError(status) from exc
        log.warning("learn %s %s: HTTP %s", method, path, status)
        if status in (401, 403):
            raise Misconfigured(f"learn platform refused the client credentials (HTTP {status})")
        if status == 404:
            raise NotFound("learn platform has no such resource (HTTP 404)")
        if status in _BUNDLE_REJECTED:
            raise BundleRejected(status, _error_code(response))
        raise UpstreamError(status)


def _error_code(response: httpx.Response) -> str:
    """The `error` code of a platform error body; `unknown` when the body has none."""
    try:
        body = response.json()
    except ValueError:
        return "unknown"
    code = body.get("error") if isinstance(body, dict) else None
    return code if isinstance(code, str) and code else "unknown"


def learn_client(cfg: Config) -> LearnClient:
    """A LearnClient whose tokens come from the cached TokenSources of this Config object."""
    return LearnClient(cfg, token_sources(cfg))
