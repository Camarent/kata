"""Worker client for the core job API: pull a job, report its topic or fail it.

Loopback by default: the worker talks to the core on this machine, or to a host listed in
`[worker] core_hosts` (the in-network core in the container deployment). The bearer token is an
OAuth client-credentials access token of the `[worker]` client (client_id, scope, resource and
client_secret_env / client_secret_file), fetched and cached by `kata_core.learn.credentials`.
"""

from __future__ import annotations

import http.client
import json
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any
from urllib.parse import SplitResult, urlencode, urlsplit

from kata_core.learn.credentials import TokenError, TokenSource, load_client_secret

if TYPE_CHECKING:
    from kata_core.config import Config
    from kata_worker.providers.base import TokenUsage

LOOPBACK_HOSTS = frozenset({"127.0.0.1", "::1", "localhost"})
ALLOWED_SCHEMES = frozenset({"http", "https"})
OK = 200
NO_CONTENT = 204
NOT_FOUND = 404
UNAUTHORIZED = 401
# The `[worker]` section holds this client's id, scope, resource and secret keys.
WORKER_SECTION = "worker"
EXAM_ANALYSIS_PATH = "/exam-mode/analysis"
# The kind the core claims when a pull names no kind (D2): old workers keep getting `tag` jobs.
DEFAULT_KIND = "tag"
# The kind of relay calls the add-on answers; the default of the relay calls and presence methods.
RELAY_KIND = "relay.chat"


class CoreError(Exception):
    """The core answered with an unexpected status or an unreadable body."""


class DocumentUnavailable(CoreError):
    """The job's document is permanently unusable: missing (404), over max_file_bytes or without a Content-Type.

    Retrying cannot fix it, so the handler fails the job instead of leaving it to re-lease.
    """


@dataclass(frozen=True)
class Job:
    id: int
    payload: str
    kind: str = DEFAULT_KIND
    # The lease the core granted; the client sends it back on result, output and fail.
    lease_expires_at: str | None = None
    # The job's owner; None when the core did not send one (an older core).
    user_id: int | None = None


@dataclass(frozen=True)
class ExamAnalysisItem:
    """One leased exam question. The question and its choices are left out of repr: never log them."""

    ticket: int
    session_id: int
    position: int
    question: str = field(repr=False)
    choices: tuple[str, ...] = field(repr=False)
    picked: int | None
    # The question's owner; None when the core did not send one (an older core).
    user_id: int | None = None


@dataclass(frozen=True)
class RelayCallState:
    """The state of one relay call. The answer is left out of repr: never log it."""

    state: str
    answer: str | None = field(default=None, repr=False)
    reason: str | None = None


def _loopback_base(core_url: str, core_hosts: Sequence[str]) -> SplitResult:
    parts = urlsplit(core_url)
    if parts.scheme not in ALLOWED_SCHEMES:
        raise ValueError(f"core_url scheme must be http or https: {core_url!r}")
    # hostname is the parsed host (no userinfo, no port); compare whole names, never prefixes.
    # core_hosts lists the in-network core names the deployment allows (e.g. the compose service).
    if parts.hostname not in LOOPBACK_HOSTS and parts.hostname not in core_hosts:
        raise ValueError(
            "core_url must point at loopback (127.0.0.1, ::1 or localhost) "
            f"or a host in [worker] core_hosts: {core_url!r}"
        )
    return parts


def worker_token_source(cfg: Config) -> TokenSource:
    """The client-credentials token source of the `[worker]` client; the secret is read from its env var or file.

    Raises TokenError when no secret is configured, so a worker without credentials fails at startup.
    """
    section = WORKER_SECTION
    load_client_secret(cfg, section)
    return TokenSource(
        cfg,
        str(cfg.get(section, "client_id")),
        str(cfg.get(section, "scope")),
        str(cfg.get(section, "resource")),
        section=section,
    )


class CoreClient:
    """Calls the core job routes over a loopback connection per request, with a bearer access token."""

    def __init__(self, cfg: Config, token_source: TokenSource | None = None) -> None:
        core_hosts = [str(host) for host in cfg.get("worker", "core_hosts")]
        self._parts = _loopback_base(str(cfg.get("worker", "core_url")), core_hosts)
        self._timeout = float(cfg.get("worker", "request_timeout_seconds"))
        self._tokens = token_source if token_source is not None else worker_token_source(cfg)
        self._cfg = cfg
        # job id -> lease_expires_at of the lease this client holds, so a late call on a re-leased job is refused.
        self._leases: dict[int, str] = {}
        # Usage route of the job or exam question `serving` / `serving_exam` binds; None outside one.
        self._bound: str | None = None
        # Document route of the job `serving` binds; None outside a leased job.
        self._bound_document: str | None = None

    @contextmanager
    def serving(self, job_id: int, lease_expires_at: str | None) -> Iterator[None]:
        """Bind a leased job for the block: the ledger calls made inside charge its owner.

        The binding is restored on exit to the one before the block, even when the block raises,
        so a nested `serving` does not unbind the outer job.
        """
        suffix = ""
        if lease_expires_at is not None:
            suffix = f"?{urlencode({'lease_expires_at': lease_expires_at})}"
        with self._bind(f"/jobs/{job_id}/usage{suffix}", f"/jobs/{job_id}/document/file{suffix}"):
            yield

    @contextmanager
    def serving_exam(self, ticket: int) -> Iterator[None]:
        """Bind a leased exam question for the block: the ledger calls made inside charge its owner."""
        with self._bind(f"{EXAM_ANALYSIS_PATH}/{ticket}/usage", None):
            yield

    @contextmanager
    def _bind(self, usage_path: str, document_path: str | None) -> Iterator[None]:
        previous = (self._bound, self._bound_document)
        self._bound, self._bound_document = usage_path, document_path
        try:
            yield
        finally:
            self._bound, self._bound_document = previous

    def _usage_path(self) -> str:
        """The usage route of the bound job or question; CoreError when nothing is bound."""
        if self._bound is None:
            raise CoreError("no job bound: the cost ledger needs a leased job or exam question")
        return self._bound

    def _addon_usage_path(self) -> str:
        """The add-on usage route of the bound job: `/addon` goes before the lease query, not after it."""
        usage_path, separator, query = self._usage_path().partition("?")
        return f"{usage_path}/addon{separator}{query}"

    def _leased_path(self, job_id: int, action: str) -> str:
        path = f"/jobs/{job_id}/{action}"
        lease = self._leases.get(job_id)
        return path if lease is None else f"{path}?{urlencode({'lease_expires_at': lease})}"

    def _connect(self) -> http.client.HTTPConnection:
        host = self._parts.hostname or ""
        if self._parts.scheme == "https":
            return http.client.HTTPSConnection(host, self._parts.port, timeout=self._timeout)
        return http.client.HTTPConnection(host, self._parts.port, timeout=self._timeout)

    def _send(
        self,
        method: str,
        path: str,
        data: bytes | None,
        extra: dict[str, str],
        read_limit: int | None,
    ) -> tuple[int, str, bytes]:
        """One request with a fresh access token; the body is read in full, or at most read_limit + 1 bytes."""
        try:
            token = self._tokens.get()
        except TokenError as exc:
            raise CoreError(f"worker token unavailable: {exc}") from exc
        headers = {"Authorization": f"Bearer {token}", **extra}
        base = self._parts.path.rstrip("/")
        conn = self._connect()
        try:
            conn.request(method, base + path, body=data, headers=headers)
            resp = conn.getresponse()
            raw = resp.read() if read_limit is None else resp.read(read_limit + 1)
            return resp.status, resp.getheader("Content-Type", ""), raw
        finally:
            conn.close()

    def _exchange(
        self, method: str, path: str, body: Any = None, read_limit: int | None = None
    ) -> tuple[int, str, bytes]:
        data = None
        extra: dict[str, str] = {}
        if body is not None:
            data = json.dumps(body).encode()
            extra["Content-Type"] = "application/json"
        status, content_type, raw = self._send(method, path, data, extra, read_limit)
        if status == UNAUTHORIZED:
            # The cached token was rejected (rotated or revoked): drop it and retry once with a new one.
            self._tokens.forget()
            status, content_type, raw = self._send(method, path, data, extra, read_limit)
        return status, content_type, raw

    def _call(self, method: str, path: str, body: Any = None) -> tuple[int, bytes]:
        status, _, raw = self._exchange(method, path, body)
        return status, raw

    def _fetch(self, path: str, limit: int) -> tuple[int, str, bytes]:
        """GET one raw body: its status, its Content-Type and at most limit + 1 bytes of it."""
        return self._exchange("GET", path, read_limit=limit)

    def document_file(self) -> tuple[str, bytes]:
        """The stored media type and raw bytes of the document of the bound job.

        CoreError when no job is bound or the core cannot be reached (a socket error or timeout is
        retried, never a DocumentUnavailable). A 404, a body over `[reader] max_file_bytes` or a
        missing Content-Type is a DocumentUnavailable; any other non-200 answer is a plain CoreError.
        """
        if self._bound_document is None:
            raise CoreError("no job bound: the reader needs a leased job's document")
        path = self._bound_document
        limit = int(self._cfg.get("reader", "max_file_bytes"))
        try:
            status, content_type, raw = self._fetch(path, limit)
        except (OSError, http.client.HTTPException) as exc:
            raise CoreError(f"GET job document: core unreachable: {exc}") from exc
        if status == NOT_FOUND:
            raise DocumentUnavailable("GET job document -> 404")
        if status != OK:
            raise CoreError(f"GET job document -> {status}")
        if len(raw) > limit:
            raise DocumentUnavailable("GET job document: body over max_file_bytes")
        media_type = content_type.split(";", 1)[0].strip()
        if not media_type:
            raise DocumentUnavailable("GET job document: no Content-Type")
        return media_type, raw

    def next_job(self, kinds: Sequence[str] = ()) -> Job | None:
        """Lease the oldest queued job of the named kinds; None when the core answers 204.

        With no kinds named, the core claims `tag` jobs only.
        """
        query = urlencode([("kind", kind) for kind in kinds])
        path = f"/jobs/next?{query}" if query else "/jobs/next"
        status, raw = self._call("GET", path)
        if status == NO_CONTENT:
            return None
        if status != 200:
            raise CoreError(f"GET {path} -> {status}")
        try:
            data = json.loads(raw)
            lease = data.get("lease_expires_at")
            owner = data.get("user_id")
            job = Job(
                id=int(data["id"]),
                payload=str(data["payload"]),
                kind=str(data.get("kind", DEFAULT_KIND)),
                lease_expires_at=None if lease is None else str(lease),
                user_id=None if owner is None else int(owner),
            )
            if job.lease_expires_at is not None:
                self._leases[job.id] = job.lease_expires_at
            return job
        except (ValueError, KeyError, TypeError, AttributeError) as exc:
            raise CoreError(f"GET {path}: unreadable job body") from exc

    def report(self, job_id: int, category: str, topic: str) -> None:
        """Complete a leased job with the topic it resolved to."""
        status, _ = self._call(
            "POST", self._leased_path(job_id, "result"), {"category": category, "topic": topic}
        )
        self._leases.pop(job_id, None)
        if status != NO_CONTENT:
            raise CoreError(f"POST /jobs/{job_id}/result -> {status}")

    def output(self, job_id: int, obj: Mapping[str, Any]) -> None:
        """Post a kind's output object for a leased job; the core runs the kind's output hook."""
        status, _ = self._call("POST", self._leased_path(job_id, "output"), {"output": dict(obj)})
        self._leases.pop(job_id, None)
        if status != NO_CONTENT:
            raise CoreError(f"POST /jobs/{job_id}/output -> {status}")

    def fail(
        self,
        job_id: int,
        error: str | None = None,
        detail: Sequence[Mapping[str, str]] | None = None,
    ) -> None:
        """Mark a leased job as failed. `error` is a fixed reason code and `detail` the per-provider
        outcomes; the core stores both as the job output. `detail` is posted only when non-empty."""
        body: dict[str, Any] | None = None
        if error is not None or detail:
            body = {}
            if error is not None:
                body["error"] = error
            if detail:
                body["detail"] = [dict(entry) for entry in detail]
        status, _ = self._call("POST", self._leased_path(job_id, "fail"), body)
        self._leases.pop(job_id, None)
        if status != NO_CONTENT:
            raise CoreError(f"POST /jobs/{job_id}/fail -> {status}")

    def next_exam_analysis(self) -> ExamAnalysisItem | None:
        """Lease the oldest queued exam question; None when the lane is empty (204) or has no route (404)."""
        path = f"{EXAM_ANALYSIS_PATH}/next"
        status, raw = self._call("GET", path)
        if status in (NO_CONTENT, NOT_FOUND):
            return None
        if status != OK:
            raise CoreError(f"GET {path} -> {status}")
        try:
            data = json.loads(raw)
            choices = data["choices"]
            if not isinstance(choices, list):
                raise TypeError("choices is not a list")
            picked = data["picked"]
            owner = data.get("user_id")
            return ExamAnalysisItem(
                ticket=int(data["ticket"]),
                session_id=int(data["session_id"]),
                position=int(data["position"]),
                question=str(data["question"]),
                choices=tuple(str(choice) for choice in choices),
                picked=None if picked is None else int(picked),
                user_id=None if owner is None else int(owner),
            )
        except (ValueError, KeyError, TypeError, AttributeError) as exc:
            raise CoreError(f"GET {path}: unreadable exam analysis body") from exc

    def report_exam_analysis(
        self, ticket: int, topic: str | None, concepts: Sequence[str], outcome: str
    ) -> None:
        """Post the analysis of one leased exam question; the core checks its shape and stores it."""
        path = f"{EXAM_ANALYSIS_PATH}/{ticket}/output"
        body = {"topic": topic, "concepts": list(concepts), "outcome": outcome}
        status, _ = self._call("POST", path, body)
        if status != NO_CONTENT:
            raise CoreError(f"POST {path} -> {status}")

    def fail_exam_analysis(self, ticket: int) -> None:
        """Give one leased exam question back to the lane."""
        path = f"{EXAM_ANALYSIS_PATH}/{ticket}/fail"
        status, _ = self._call("POST", path)
        if status != NO_CONTENT:
            raise CoreError(f"POST {path} -> {status}")

    def record_usage(self, micro_usd: int) -> None:
        """Add spend in micro-USD to the bound job's owner for today on the core.

        Raises CoreError when no job is bound (see `serving`) or the core refuses the call.
        """
        path = self._usage_path()
        status, _ = self._call("POST", path, {"micro_usd": micro_usd})
        if status != NO_CONTENT:
            raise CoreError(f"POST {path} -> {status}")

    def record_addon_usage(self, model: str, usage: TokenUsage) -> None:
        """Add the token counts of one add-on call of `model` to the bound job owner's usage on the core.

        Posts under the bound usage path (`serving`). Raises CoreError when no job is bound or the
        core refuses the call.
        """
        path = self._addon_usage_path()
        body = {
            "model": model,
            "input_tokens": usage.input_tokens,
            "output_tokens": usage.output_tokens,
            "cache_creation_input_tokens": usage.cache_creation_input_tokens,
            "cache_read_input_tokens": usage.cache_read_input_tokens,
        }
        status, _ = self._call("POST", path, body)
        if status != NO_CONTENT:
            raise CoreError(f"POST {path} -> {status}")

    def usage_today(self) -> int:
        """Today's spend in micro-USD of the bound job's owner, as the core counts it.

        Raises CoreError when no job is bound (see `serving`) or the core refuses the call.
        """
        path = self._usage_path()
        status, raw = self._call("GET", path)
        if status != OK:
            raise CoreError(f"GET {path} -> {status}")
        try:
            return int(json.loads(raw)["micro_usd"])
        except (ValueError, KeyError, TypeError) as exc:
            raise CoreError(f"GET {path}: unreadable usage body") from exc

    def enqueue_relay_call(self, user_id: int, request: str, kind: str = RELAY_KIND) -> int:
        """Queue `request` as a relay call of `kind` of `user_id` on the core; returns the call id."""
        path = "/relay/calls"
        body = {"user_id": user_id, "request": request, "kind": kind}
        status, raw = self._call("POST", path, body)
        if status != OK:
            raise CoreError(f"POST {path} -> {status}")
        try:
            return int(json.loads(raw)["id"])
        except (ValueError, KeyError, TypeError) as exc:
            raise CoreError(f"POST {path}: unreadable call body") from exc

    def poll_relay_call(self, job_id: int, user_id: int) -> RelayCallState:
        """State of relay call `job_id` of `user_id`: its answer once done, its reason once failed."""
        path = f"/relay/calls/{job_id}?{urlencode({'user_id': user_id})}"
        status, raw = self._call("GET", path)
        if status != OK:
            raise CoreError(f"GET /relay/calls/{job_id} -> {status}")
        try:
            data = json.loads(raw)
            output = data.get("output") or {}
            answer = output.get("answer")
            if answer is None and "text" in output:
                # A contract v2 result is stored as the output itself: its JSON is the answer text.
                answer = json.dumps(output)
            reason = output.get("reason")
            return RelayCallState(
                state=str(data["status"]),
                answer=None if answer is None else str(answer),
                reason=None if reason is None else str(reason),
            )
        except (ValueError, KeyError, TypeError, AttributeError) as exc:
            raise CoreError(f"GET /relay/calls/{job_id}: unreadable call body") from exc

    def relay_presence_checked(self, user_id: int, kind: str = RELAY_KIND) -> bool:
        """Whether the add-on of `user_id` polled the core for `kind` within its presence window.

        Raises CoreError when the core is unreachable, refuses the call or sends an unreadable body,
        so the caller can tell an outage from an add-on that is not polling.
        """
        path = f"/relay/presence?{urlencode({'user_id': user_id, 'kind': kind})}"
        try:
            status, raw = self._call("GET", path)
        except (OSError, http.client.HTTPException) as exc:
            raise CoreError(f"GET {path}: core unreachable: {exc}") from exc
        if status != OK:
            raise CoreError(f"GET {path} -> {status}")
        try:
            polled = json.loads(raw)["polled_recently"]
        except (ValueError, KeyError, TypeError) as exc:
            raise CoreError(f"GET {path}: unreadable presence body") from exc
        return polled is True

    def relay_presence(self, user_id: int, kind: str = RELAY_KIND) -> bool:
        """Whether the add-on of `user_id` polled the core for `kind` within its presence window.

        A CoreError (core refused the call, unreadable body, core unreachable) answers False: the
        caller then skips the relay instead of queueing a call no add-on will take.
        """
        try:
            return self.relay_presence_checked(user_id, kind)
        except CoreError:
            return False
