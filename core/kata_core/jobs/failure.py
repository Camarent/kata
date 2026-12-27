"""Fixed reason codes a worker may store on a failed job: the code only, never a host, URL or message.

The worker maps each provider failure to one code and posts it with the fail call; the core stores
it as the job output `{"error": code}`, which GET /jobs/{id} returns to the owner.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

# The seven provider error reasons shared with the add-on (extension/src/providerReasons.ts). A fixed set.
ProviderReason = Literal[
    "no_credit",
    "key_rejected",
    "model_not_found",
    "too_large",
    "secret_blocked",
    "offline",
    "permission_missing",
]

# Every value of ProviderReason is listed here once; the proof test reads this source text.
FailureCode = Literal[
    "relay_offline",
    "relay_timeout",
    "model_error",
    "parse_error",
    "provider_unavailable",
    "no_cloud_key",
    "no_engine",
    "secret_blocked",
    "local_unreachable",
    "local_timeout",
    "local_busy",
    "cloud_error",
    "all_failed",
    "no_credit",
    "key_rejected",
    "model_not_found",
    "too_large",
    "offline",
    "permission_missing",
]

# Why one provider in the worker's chain was passed over or failed. A fixed set: no free text.
FailureOutcome = Literal[
    "not_configured",
    "class_not_allowed",
    "skipped",
    "no_vision",
    "timeout",
    "unreachable",
    "model_error",
    "parse_error",
    "no_cloud_key",
    "unavailable",
    "no_engine",
    "secret_blocked",
    "no_credit",
    "key_rejected",
    "model_not_found",
    "too_large",
    "offline",
    "permission_missing",
]

# Which secret kind the worker's scan blocked. A fixed set: no free text.
SecretRule = Literal[
    "aws_access_key",
    "github_token",
    "private_key",
    "password_assignment",
    "high_entropy",
]

# Where the blocked secret was found: the system prompt or the user's message.
FoundIn = Literal["system", "user"]


class ProviderOutcome(BaseModel):
    # the provider name as the worker's config spells it: lower case letters, digits, underscore
    provider: str = Field(pattern=r"^[a-z0-9_]{1,32}$")
    outcome: FailureOutcome
    # set only when the outcome is secret_blocked: which secret kind and where it was found
    rule: SecretRule | None = None
    found_in: FoundIn | None = None
    # set only for a parse_error outcome: the parser's short message, never page text; at most 120 characters
    message: str | None = Field(default=None, max_length=120)
