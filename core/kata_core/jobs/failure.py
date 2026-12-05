"""Fixed reason codes a worker may store on a failed job: the code only, never a host, URL or message.

The worker maps each provider failure to one code and posts it with the fail call; the core stores
it as the job output `{"error": code}`, which GET /jobs/{id} returns to the owner.
"""

from __future__ import annotations

from typing import Literal

FailureCode = Literal[
    "relay_offline", "relay_timeout", "model_error", "provider_unavailable", "no_cloud_key"
]
