"""OIDC access-token validator: signature, typ, iss/aud/exp, JWKS cache and key refresh.

Keys are generated per module; the JWKS is a fake fetch callable, so nothing goes to the network.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from kata_core.auth.oidc import OidcValidator
from kata_core.config import Config

ISSUER = "https://idp.example.test"
AUDIENCE = "kata-api"
TOKEN_TYP = "at+jwt"
NOW = 1_800_000_000.0
CACHE_SECONDS = 3600
UNKNOWN_KID_SECONDS = 300
HTTP_TIMEOUT_SECONDS = 7


def _config(
    issuer: str = ISSUER, audience: str = AUDIENCE, audiences: tuple[str, ...] = ()
) -> Config:
    return Config(
        sections={
            "oidc": {
                "issuer": issuer,
                "audience": audience,
                "audiences": list(audiences),
                "token_typ": TOKEN_TYP,
                "jwks_cache_seconds": CACHE_SECONDS,
                "jwks_unknown_kid_refresh_seconds": UNKNOWN_KID_SECONDS,
                "http_timeout_seconds": HTTP_TIMEOUT_SECONDS,
            }
        }
    )


@dataclass
class FakeIdp:
    """Publishes JWKS documents and counts fetches. `keys` maps kid to the public JWK."""

    keys: dict[str, dict[str, Any]] = field(default_factory=dict)
    fetches: list[str] = field(default_factory=list)
    fail: bool = False

    def publish(self, kid: str, private: RSAPrivateKey) -> None:
        jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(private.public_key()))
        jwk.update({"kid": kid, "alg": "RS256", "use": "sig"})
        self.keys[kid] = jwk

    def fetch(self, url: str) -> bytes:
        self.fetches.append(url)
        if self.fail:
            raise httpx.ConnectError("jwks unreachable")
        return json.dumps({"keys": list(self.keys.values())}).encode()


@dataclass
class Clock:
    now: float = NOW

    def __call__(self) -> float:
        return self.now


@pytest.fixture(scope="module")
def key_a() -> RSAPrivateKey:
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


@pytest.fixture(scope="module")
def key_b() -> RSAPrivateKey:
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


@pytest.fixture
def idp(key_a: RSAPrivateKey) -> FakeIdp:
    idp = FakeIdp()
    idp.publish("k1", key_a)
    return idp


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def make_token(key_a: RSAPrivateKey) -> Callable[..., str]:
    def build(
        *,
        private: RSAPrivateKey = key_a,
        kid: str = "k1",
        typ: str = TOKEN_TYP,
        iss: str = ISSUER,
        aud: Any = AUDIENCE,
        exp: Any = NOW + 600,
        alg: str = "RS256",
        secret: Any = None,
    ) -> str:
        # No iat: PyJWT would check it against the real clock, not the injected one.
        payload = {"sub": "user-7", "iss": iss, "aud": aud, "exp": exp}
        headers = {"typ": typ, "kid": kid}
        return jwt.encode(
            payload, secret if secret is not None else private, algorithm=alg, headers=headers
        )

    return build


@pytest.fixture
def validator(idp: FakeIdp, clock: Clock) -> OidcValidator:
    return OidcValidator(_config(), fetch=idp.fetch, clock=clock)


def test_valid_token_returns_claims(
    validator: OidcValidator, make_token: Callable[..., str]
) -> None:
    claims = validator.validate(make_token())
    assert claims is not None
    assert claims.subject == "user-7"
    assert claims.issuer == ISSUER
    assert claims.audience == AUDIENCE
    assert claims.expires_at == NOW + 600


def test_expired_token_rejected(
    validator: OidcValidator, make_token: Callable[..., str], clock: Clock
) -> None:
    token = make_token(exp=NOW + 600)
    clock.now = NOW + 601
    assert validator.validate(token) is None


def test_wrong_issuer_rejected(validator: OidcValidator, make_token: Callable[..., str]) -> None:
    assert validator.validate(make_token(iss="https://evil.example.test")) is None


def test_wrong_audience_rejected(validator: OidcValidator, make_token: Callable[..., str]) -> None:
    assert validator.validate(make_token(aud="other-api")) is None


@pytest.mark.parametrize("aud", ["kata-api", "kata-web"])
def test_every_listed_audience_accepted(
    idp: FakeIdp, clock: Clock, make_token: Callable[..., str], aud: str
) -> None:
    validator = OidcValidator(
        _config(audience="", audiences=("kata-api", "kata-web")), fetch=idp.fetch, clock=clock
    )
    claims = validator.validate(make_token(aud=aud))
    assert claims is not None
    assert claims.audience == aud


def test_unlisted_audience_rejected_with_audiences_list(
    idp: FakeIdp, clock: Clock, make_token: Callable[..., str]
) -> None:
    validator = OidcValidator(
        _config(audience="", audiences=("kata-api", "kata-web")), fetch=idp.fetch, clock=clock
    )
    assert validator.validate(make_token(aud="other-api")) is None


def test_token_with_one_listed_audience_in_array_accepted(
    idp: FakeIdp, clock: Clock, make_token: Callable[..., str]
) -> None:
    validator = OidcValidator(
        _config(audience="", audiences=("kata-web",)), fetch=idp.fetch, clock=clock
    )
    claims = validator.validate(make_token(aud=["other-api", "kata-web"]))
    assert claims is not None
    assert claims.audience == "kata-web"


def test_non_string_audience_entry_rejected_not_raised(
    idp: FakeIdp, clock: Clock, make_token: Callable[..., str]
) -> None:
    validator = OidcValidator(
        _config(audience="", audiences=("kata-api",)), fetch=idp.fetch, clock=clock
    )
    assert validator.validate(make_token(aud=["kata-api", {}])) is None


def test_no_audience_configured_rejects_everything(
    idp: FakeIdp, clock: Clock, make_token: Callable[..., str]
) -> None:
    validator = OidcValidator(_config(audience="", audiences=()), fetch=idp.fetch, clock=clock)
    assert validator.validate(make_token()) is None
    assert idp.fetches == []


def test_wrong_typ_rejected(validator: OidcValidator, make_token: Callable[..., str]) -> None:
    assert validator.validate(make_token(typ="JWT")) is None


def test_bad_signature_rejected(
    validator: OidcValidator, make_token: Callable[..., str], key_b: RSAPrivateKey
) -> None:
    assert validator.validate(make_token(private=key_b)) is None


def test_alg_none_rejected(validator: OidcValidator, make_token: Callable[..., str]) -> None:
    assert validator.validate(make_token(alg="none", secret="")) is None


def test_alg_confusion_hs256_with_public_key_rejected(
    validator: OidcValidator, key_a: RSAPrivateKey, make_token: Callable[..., str]
) -> None:
    # PyJWT 2.15 refuses to sign HS256 with a public key (PEM or DER), so the attacker's token is
    # forged by hand: base64url header and payload, HMAC-SHA256 keyed with the public key's DER bytes.
    public_der = key_a.public_key().public_bytes(
        encoding=Encoding.DER, format=PublicFormat.SubjectPublicKeyInfo
    )

    def b64(raw: bytes) -> bytes:
        return base64.urlsafe_b64encode(raw).rstrip(b"=")

    header = {"alg": "HS256", "typ": TOKEN_TYP, "kid": "k1"}
    payload = {"sub": "user-7", "iss": ISSUER, "aud": AUDIENCE, "exp": NOW + 600}
    signing_input = b64(json.dumps(header).encode()) + b"." + b64(json.dumps(payload).encode())
    signature = hmac.new(public_der, signing_input, hashlib.sha256).digest()
    forged = (signing_input + b"." + b64(signature)).decode()
    assert validator.validate(forged) is None
    # Control: the same forgery with the validator's own checks passes for a genuine RS256 token.
    assert validator.validate(make_token()) is not None


def test_disabled_when_issuer_empty(
    make_token: Callable[..., str], idp: FakeIdp, clock: Clock
) -> None:
    validator = OidcValidator(_config(issuer=""), fetch=idp.fetch, clock=clock)
    assert validator.enabled is False
    assert validator.validate(make_token()) is None
    assert idp.fetches == []


def test_jwks_cached_within_window(
    validator: OidcValidator, idp: FakeIdp, make_token: Callable[..., str], clock: Clock
) -> None:
    validator.validate(make_token())
    clock.now = NOW + CACHE_SECONDS - 1
    validator.validate(make_token())
    assert len(idp.fetches) == 1


def test_jwks_refetched_after_cache_window(
    validator: OidcValidator, idp: FakeIdp, make_token: Callable[..., str], clock: Clock
) -> None:
    validator.validate(make_token())
    clock.now = NOW + CACHE_SECONDS
    validator.validate(make_token())
    assert len(idp.fetches) == 2


def test_unknown_kid_forces_one_refresh(
    validator: OidcValidator,
    idp: FakeIdp,
    key_b: RSAPrivateKey,
    make_token: Callable[..., str],
) -> None:
    assert validator.validate(make_token()) is not None
    idp.publish("k2", key_b)
    claims = validator.validate(make_token(private=key_b, kid="k2"))
    assert claims is not None
    assert len(idp.fetches) == 2


def test_unknown_kid_refresh_is_rate_limited(
    validator: OidcValidator,
    idp: FakeIdp,
    clock: Clock,
    make_token: Callable[..., str],
    key_b: RSAPrivateKey,
) -> None:
    validator.validate(make_token())
    assert validator.validate(make_token(private=key_b, kid="ghost")) is None
    clock.now = NOW + UNKNOWN_KID_SECONDS - 1
    assert validator.validate(make_token(private=key_b, kid="ghost")) is None
    assert len(idp.fetches) == 2


def test_jwks_fetch_error_fails_closed(
    idp: FakeIdp, clock: Clock, make_token: Callable[..., str]
) -> None:
    idp.fail = True
    validator = OidcValidator(_config(), fetch=idp.fetch, clock=clock)
    assert validator.validate(make_token()) is None


def test_default_fetch_uses_configured_timeout(
    monkeypatch: pytest.MonkeyPatch, clock: Clock, make_token: Callable[..., str]
) -> None:
    timeouts: list[object] = []

    def fake_get(url: str, *, timeout: object) -> None:
        timeouts.append(timeout)
        raise httpx.ConnectError("no network in tests")

    monkeypatch.setattr(httpx, "get", fake_get)
    validator = OidcValidator(_config(), clock=clock)
    assert validator.validate(make_token()) is None
    assert timeouts == [HTTP_TIMEOUT_SECONDS]


def test_failed_jwks_fetch_is_not_retried_within_window(
    validator: OidcValidator, idp: FakeIdp, clock: Clock, make_token: Callable[..., str]
) -> None:
    idp.fail = True
    for _ in range(5):
        assert validator.validate(make_token()) is None
    assert len(idp.fetches) == 1
    clock.now = NOW + UNKNOWN_KID_SECONDS
    assert validator.validate(make_token()) is None
    assert len(idp.fetches) == 2


@pytest.mark.parametrize(
    "exp",
    ["soon", [NOW + 600], float("nan"), float("inf"), 10**400, True, None],
)
def test_non_numeric_or_non_finite_exp_rejected(
    validator: OidcValidator, make_token: Callable[..., str], exp: Any
) -> None:
    assert validator.validate(make_token(exp=exp)) is None
