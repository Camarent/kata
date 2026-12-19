"""Canned model replies for the study asks, in the line format of kata_core.study.prompts."""

from __future__ import annotations

REWRITE_REPLY = "QUESTION|What does a lease expiry release?|The job becomes claimable again.\n"

GRADE_REPLY = "GRADE|partial|names the lease but not the expiry time\n"

EXPLAIN_BACK_REPLY = (
    "COVERED|1\nMISSED|2\nWRONG|3|says the expiry is never set\nASK|2|When does a lease expire?\n"
)

OFFER_REPLY = "OFFER|lease expiry|It decides when a claimed job becomes claimable again.\n"

ASSISTANT_REPLY = "REPLY|A lease is a timed claim on a job that a worker must renew.\n"
