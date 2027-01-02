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

## Scheduling and reminders (owner decision 8)

Owner decision 8: the roadmap replaces ruling 48 (kata does no scheduling). The decision record is in [decisions.md](decisions.md), "Scheduling and reminders: the roadmap replaces ruling 48". Done:

- Goal date: a track goal has a date, set or cleared from the Goals tab (`PATCH /v1/tracks/{id}/goals/{goal_id}`).
- Daily next step: the daily session names the next thing to read when the day is empty.
- Weekly check: one goal per check, behind goals first, then the earliest date; a dismissed pace message stays away for 7 days.
- Reminder: one reminder a day at the time the person sets, quieter after reminders are ignored; the notifications permission is optional and asked when reminders are turned on.
- First run: goal, model and first page steps, with Skip.

Open: none in this item.

## Courses as a guided path (F14, owner decision 10)

Owner decision 10: kata plans and tracks; the course site shows lessons and runs exams. The decision record is in [decisions.md](decisions.md), "Owner decision 10: kata plans and tracks, the course site runs the lessons (F14)". Done:

- Outline: a goal's path is planned from its concepts without a model; the person edits it, then starts it.
- Lessons: written by a `course.lesson` job when the person opens one; each has an explanation, quotes from its sources, an example, practice and a check.
- Check: answers are evidence in the learning record; a Known concept is lowered only after asking, with the failed answer shown.
- Today and track detail: the lesson step opens its path; Generate course plans the goal's path.
- Migration `0045` adds the path tables and drops nothing.

Open: none in this item.

## Latency log and summary

The core API writes one latency log line per request, and `scripts/dev/latency_summary.py` summarises those lines per route, while the client and API cleanup item stays open for the owner because it is not a small job.
