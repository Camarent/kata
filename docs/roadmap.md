# Roadmap

Planned work that has no stage yet. Items are lettered for reference in the queue.

## Desktop assistant (item C)

A normal Windows app, always running, for the case "Blender is open and I do not know how to make a spline".

- A global hotkey, caught by the app.
- A push-to-talk voice question (no typing), answered in a small temporary popup (a quick helper bubble).
- The flow: transcribe the question; check the knowledge base first (the user knows splines from 3ds Max, so map the known concept to the Blender one); use the target app's MCP server when one is present (for example a Blender MCP server); take a screenshot for context; recommend the hotkey or the steps; then write a remark into the knowledge base as the card the user needs next.
- Needs: screenshot capture, speech to text, an MCP client, and knowledge lookup through the existing client API.
- The same API will serve the planned VS Code client, so the client and API cleanup comes first.
- Out of scope until then: an agent that clicks for the user.

## Latency log and summary

The core API writes one latency log line per request, and `scripts/dev/latency_summary.py` summarises those lines per route, while the client and API cleanup item stays open for the owner because it is not a small job.
