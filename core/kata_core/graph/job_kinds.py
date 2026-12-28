"""Graph job kinds, found by the job runner through `load_registry`.

`scan.graph` has an output hook that stores the page's rows in the kg_ tables and queues one
`scan.match` job per stored concept. `scan.match` is claimed by the worker. The match kind is
defined in scan_rows, which queues it, and re-exported here.
"""

from __future__ import annotations

from kata_core.graph.match_output import match_output_hook
from kata_core.graph.scan_output import scan_graph_output_hook
from kata_core.graph.scan_rows import SCAN_MATCH_KIND
from kata_core.jobs.runner import Handler, OutputHook

__all__ = ["HANDLERS", "OUTPUT_HOOKS", "SCAN_GRAPH_KIND", "SCAN_MATCH_KIND"]

SCAN_GRAPH_KIND = "scan.graph"

HANDLERS: dict[str, Handler] = {}
OUTPUT_HOOKS: dict[str, OutputHook] = {
    SCAN_GRAPH_KIND: scan_graph_output_hook,
    SCAN_MATCH_KIND: match_output_hook,
}
