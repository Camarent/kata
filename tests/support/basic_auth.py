"""Expected HTTP Basic header of a client-credentials token request, for tests of the token sources."""

from __future__ import annotations

import base64


def basic_header(client_id: str, secret: str) -> str:
    """The Authorization value a client-credentials request must send (RFC 6749 2.3.1).

    The test ids and secrets are ASCII and free of reserved characters, so no form encoding applies.
    """
    return "Basic " + base64.b64encode(f"{client_id}:{secret}".encode("ascii")).decode("ascii")
