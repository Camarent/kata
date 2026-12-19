"""Canned model replies for the study asks, in the line format of kata_core.study.prompts."""

from __future__ import annotations

REWRITE_REPLY = "QUESTION|What does a lease expiry release?|The job becomes claimable again.\n"

GRADE_REPLY = "GRADE|partial|names the lease but not the expiry time\n"

EXPLAIN_BACK_REPLY = "ANCHOR|lease|covered\nANCHOR|expiry|missing\n"
