"""Planning job kinds, found by the job runner through `load_registry`.

`track.source_read` has an output hook: `source_read_output_hook` stores the worker's areas, topics and concepts.
"""

from __future__ import annotations

from kata_core.jobs.runner import Handler, OutputHook
from kata_core.planning.source_read import source_read_output_hook

SOURCE_READ_KIND = "track.source_read"


HANDLERS: dict[str, Handler] = {}
OUTPUT_HOOKS: dict[str, OutputHook] = {
    SOURCE_READ_KIND: source_read_output_hook,
}
