"""Config keys of the `[modelhost]` section, shared by the scheduled provider and the modelhost handlers.

The keys live here, not in providers/scheduled.py, so the handlers do not depend on the provider module.
"""

from __future__ import annotations

MODELHOST_SECTION = "modelhost"
INFO_URL_KEY = "info_url"
TIMEOUT_KEY = "capabilities_timeout_seconds"
