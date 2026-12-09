"""Dev test client: answers relay calls of a live core in place of the add-on's model.

Refuses to run unless the env var KATA_DEV_CLIENT is exactly "1" (exit 2, no network call).
Run it inside the project venv, where kata_core is importable.

Usage:
  KATA_DEV_CLIENT=1 python3 scripts/dev/dev_client.py --core-url URL [--token-env NAME]
      [--base-url URL --model NAME] [--once]

Without --base-url the built-in fake model answers. With --base-url it calls an OpenAI-compatible chat
endpoint (Ollama) at <base-url>/v1/chat/completions, sending no key. The core bearer token is read from
the env var named by --token-env (default KATA_DEV_CORE_TOKEN); the script holds no vendor key.

Model object: `answer(request: NeutralRequest) -> dict[str, Any]`, a NeutralResult-shaped dict:
  {"v": 2, "engine": request.target, "text": str, "usage": {"input_tokens", "output_tokens", "model"} | None}
It raises ModelError when it cannot answer. Tests and smoke scripts reuse FakeModel and OpenAIModel.

Protocol: GET /relay/next?target=local&target=cloud&format=2 leases one call. The answer is posted to
POST /relay/{id}/result as {"result": ...} with the lease in the query; a ModelError is posted to
POST /relay/{id}/fail with reason model_error.
"""

from __future__ import annotations

import argparse
import hashlib
import logging
import os
import sys
import threading
from collections.abc import Mapping, Sequence
from contextlib import ExitStack
from typing import Any, Protocol

import httpx
from pydantic import ValidationError

from kata_core.relay.contract import NeutralImage, NeutralRequest, NeutralResult

logger = logging.getLogger(__name__)

GATE_ENV = "KATA_DEV_CLIENT"
GATE_OPEN = "1"
TOKEN_ENV_DEFAULT = "KATA_DEV_CORE_TOKEN"
EXIT_OK = 0
EXIT_FAILED = 1
EXIT_REFUSED = 2
NEXT_PATH = "/relay/next"
POLL_QUERY = (("target", "local"), ("target", "cloud"), ("format", "2"))
RESULT_PATH = "/relay/{job_id}/result"
FAIL_PATH = "/relay/{job_id}/fail"
MODEL_ERROR = "model_error"
HTTP_NO_CONTENT = 204
CHAT_PATH = "/v1/chat/completions"
FAKE_MODEL_NAME = "dev-fake"
DIGEST_CHARS = 12
CORE_TIMEOUT_SECONDS = 30.0
MODEL_TIMEOUT_SECONDS = 120.0
IDLE_SECONDS = 1.0
MODEL_NAME_MAX = 100


class DevClientError(Exception):
    """Base error of the dev test client."""


class ModelError(DevClientError):
    """The model could not answer one request. The client posts that call as a fail."""


class Model(Protocol):
    def answer(self, request: NeutralRequest) -> dict[str, Any]: ...


class FakeModel:
    """Built-in deterministic model: the reply text is a digest of the system and user text."""

    def answer(self, request: NeutralRequest) -> dict[str, Any]:
        digest = hashlib.sha256(f"{request.system}\n{request.user}".encode()).hexdigest()
        text = f"dev fake {request.target} reply {digest[:DIGEST_CHARS]}"
        return {
            "v": 2,
            "engine": request.target,
            "text": text,
            "usage": {
                "input_tokens": len(request.user.split()),
                "output_tokens": len(text.split()),
                "model": FAKE_MODEL_NAME,
            },
        }


def _user_content(request: NeutralRequest) -> str | list[dict[str, Any]]:
    if not request.images:
        return request.user
    parts: list[dict[str, Any]] = [{"type": "text", "text": request.user}]
    for image in request.images:
        parts.append(_image_part(image))
    return parts


def _image_part(image: NeutralImage) -> dict[str, Any]:
    return {
        "type": "image_url",
        "image_url": {"url": f"data:{image.media_type};base64,{image.data}"},
    }


class OpenAIModel:
    """An OpenAI-compatible chat endpoint such as Ollama. `http` carries the base URL and the timeout."""

    def __init__(self, http: httpx.Client, model_name: str) -> None:
        self._http = http
        self._model_name = model_name

    def answer(self, request: NeutralRequest) -> dict[str, Any]:
        body: dict[str, Any] = {
            "model": self._model_name,
            "messages": [
                {"role": "system", "content": request.system},
                {"role": "user", "content": _user_content(request)},
            ],
            "max_tokens": request.max_tokens,
        }
        if request.temperature is not None:
            body["temperature"] = request.temperature
        try:
            response = self._http.post(CHAT_PATH, json=body)
            response.raise_for_status()
            data = response.json()
            choice = data["choices"][0]
            text = choice["message"]["content"]
            finish_reason = choice.get("finish_reason")
        except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError) as err:
            raise ModelError(f"chat call failed: {err.__class__.__name__}") from err
        if finish_reason == "length" or not isinstance(text, str) or not text:
            raise ModelError("reply was cut at the token limit or is empty")
        return {
            "v": 2,
            "engine": request.target,
            "text": text,
            "usage": _usage(data, self._model_name),
        }


def _usage(data: Mapping[str, Any], model_name: str) -> dict[str, Any] | None:
    usage = data.get("usage")
    if not isinstance(usage, Mapping):
        return None
    return {
        "input_tokens": usage.get("prompt_tokens", 0),
        "output_tokens": usage.get("completion_tokens", 0),
        "model": model_name[:MODEL_NAME_MAX],
    }


class DevClient:
    """Polls one core for relay calls and answers each through `model`.

    `http` carries the core base URL and the bearer token. Tests drive it with a fake transport.
    """

    def __init__(self, http: httpx.Client, model: Model) -> None:
        self._http = http
        self._model = model

    def run_once(self) -> bool:
        """Poll once and answer the leased call. Return True when a call was handled."""
        polled = self._http.get(NEXT_PATH, params=POLL_QUERY)
        if polled.status_code == HTTP_NO_CONTENT:
            return False
        polled.raise_for_status()
        call = polled.json()
        job_id = int(call["id"])
        lease = call.get("lease_expires_at")
        params = {} if lease is None else {"lease_expires_at": lease}
        request = NeutralRequest.model_validate_json(call["request"])
        try:
            result = self._answer(request)
        except ModelError as err:
            logger.warning("relay call %s failed: %s", job_id, err)
            self._post(FAIL_PATH.format(job_id=job_id), params, {"reason": MODEL_ERROR})
            return True
        self._post(RESULT_PATH.format(job_id=job_id), params, {"result": result})
        return True

    def run(self, stop: threading.Event, idle_seconds: float = IDLE_SECONDS) -> None:
        """Poll until `stop` is set. After an empty poll, wait `idle_seconds` on the stop flag."""
        while not stop.is_set():
            if not self.run_once():
                stop.wait(idle_seconds)

    def _answer(self, request: NeutralRequest) -> dict[str, Any]:
        answer = self._model.answer(request)
        try:
            result = NeutralResult.model_validate(answer)
        except ValidationError as err:
            raise ModelError("model reply is not a NeutralResult") from err
        if result.engine != request.target:
            raise ModelError(f"model answered for {result.engine}, call is for {request.target}")
        return result.model_dump(mode="json")

    def _post(self, path: str, params: Mapping[str, str], body: Mapping[str, Any]) -> None:
        response = self._http.post(path, params=params, json=body)
        if response.status_code != HTTP_NO_CONTENT:
            logger.warning("core answered %s to %s", response.status_code, path)


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Dev test client for relay calls (needs KATA_DEV_CLIENT=1)."
    )
    parser.add_argument("--core-url", required=True, help="base URL of the core")
    parser.add_argument(
        "--token-env", default=TOKEN_ENV_DEFAULT, help="env var holding the core bearer token"
    )
    parser.add_argument(
        "--base-url",
        help="OpenAI-compatible base URL (Ollama); without it the built-in fake answers",
    )
    parser.add_argument("--model", help="model name sent to --base-url")
    parser.add_argument(
        "--once", action="store_true", help="poll once, answer at most one call, exit"
    )
    return parser


def _build_model(args: argparse.Namespace, stack: ExitStack) -> Model:
    if args.base_url is None:
        return FakeModel()
    http = stack.enter_context(httpx.Client(base_url=args.base_url, timeout=MODEL_TIMEOUT_SECONDS))
    return OpenAIModel(http, args.model)


def main(argv: Sequence[str] | None = None, env: Mapping[str, str] | None = None) -> int:
    """Run the dev client. Return 2 without any network call unless KATA_DEV_CLIENT is exactly "1"."""
    environ = os.environ if env is None else env
    if environ.get(GATE_ENV) != GATE_OPEN:
        print(f"refused: set {GATE_ENV}=1 to run the dev test client", file=sys.stderr)
        return EXIT_REFUSED
    parser = _parser()
    args = parser.parse_args(argv)
    if args.model is not None and args.base_url is None:
        parser.error("--model needs --base-url")
    if args.base_url is not None and args.model is None:
        parser.error("--base-url needs --model")
    token = environ.get(args.token_env, "")
    if not token:
        print(f"no core token: set {args.token_env}", file=sys.stderr)
        return EXIT_FAILED
    with ExitStack() as stack:
        core = stack.enter_context(
            httpx.Client(
                base_url=args.core_url,
                headers={"Authorization": f"Bearer {token}"},
                timeout=CORE_TIMEOUT_SECONDS,
            )
        )
        client = DevClient(core, _build_model(args, stack))
        if args.once:
            client.run_once()
            return EXIT_OK
        try:
            client.run(threading.Event())
        except KeyboardInterrupt:
            return EXIT_OK
    return EXIT_OK


if __name__ == "__main__":
    raise SystemExit(main())
