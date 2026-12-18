"""Graph job kinds, found by the job runner through `load_registry`.

`scan.graph` has an output hook that stores the page's rows in the kg_ tables and rewrites the output.
"""

from __future__ import annotations

from kata_core.graph.scan_output import scan_graph_output_hook
from kata_core.jobs.runner import Handler, OutputHook

SCAN_GRAPH_KIND = "scan.graph"

HANDLERS: dict[str, Handler] = {}
OUTPUT_HOOKS: dict[str, OutputHook] = {
    SCAN_GRAPH_KIND: scan_graph_output_hook,
}
