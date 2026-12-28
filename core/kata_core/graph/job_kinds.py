"""Graph job kinds, found by the job runner through `load_registry`.

`scan.graph` has an output hook that checks its reply; it is claimed by the worker.
`scan.match` has an output hook that checks its reply too. The match kind
is defined in scan_rows, which queues it, and re-exported here.
"""

from __future__ import annotations

from kata_core.graph.match_output import match_output_hook
from kata_core.graph.scan_graph_output import SCAN_GRAPH_KIND, scan_graph_output_hook
from kata_core.graph.scan_rows import SCAN_MATCH_KIND
from kata_core.jobs.runner import Handler, OutputHook

__all__ = ["HANDLERS", "OUTPUT_HOOKS", "SCAN_GRAPH_KIND", "SCAN_MATCH_KIND"]

HANDLERS: dict[str, Handler] = {}
OUTPUT_HOOKS: dict[str, OutputHook] = {
    SCAN_GRAPH_KIND: scan_graph_output_hook,
    SCAN_MATCH_KIND: match_output_hook,
}
