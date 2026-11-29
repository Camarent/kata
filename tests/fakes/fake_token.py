"""Token source double for the worker client: always hands out one access token and counts forgets."""

from __future__ import annotations


class StaticToken:
    """Stands in for `kata_core.learn.credentials.TokenSource` with a fixed token."""

    def __init__(self, token: str) -> None:
        self._token = token
        self.forgets = 0

    def get(self) -> str:
        return self._token

    def forget(self) -> None:
        self.forgets += 1
