"""Auth service: the caller types that routes receive from the OIDC bearer check.

Sign-in is OIDC (`kata_core.auth.oidc`); `current_user` in `kata_core.api.deps` builds these.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class AuthContext:
    """Caller of one request, from a validated OIDC bearer token.

    `user_id` is None for a machine (client credentials) token, which never owns a user.
    `client_id` is the OAuth client of a machine token, or the `client_id` claim when present.
    """

    user_id: int | None
    client_id: str | None
    machine: bool


@dataclass(frozen=True)
class UserContext:
    """Caller of an API route: an interactive user, never a machine. Routes take this type."""

    user_id: int
    client_id: str | None
