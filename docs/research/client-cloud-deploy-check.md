# Client-cloud real-deployment check

Date: 2026-12-09. Scope: the real VM after the host file rewrite (ops-1): Pocket ID sign-in, relay presence, scan to quiz with the local engine, scan to quiz with a cloud key, and the core log check.

Status: the worktree holds no VM access, so this file records the checklist and the checks the lead runs by hand. Each result below stays `PENDING` until the lead fills it in from the VM. No result is marked as passed here.

## Pocket ID sign-in

Result: PENDING (lead, on the VM).

Check: sign in through the add-on with Pocket ID; the session opens and the add-on shows the signed-in user.

## Relay presence

Result: PENDING (lead, on the VM).

Check: the add-on reports relay presence for the local engine and for the cloud key path after the host file rewrite.

## Scan to quiz with the local engine

Result: PENDING (lead, on the VM).

Check: a scan of a page runs to a quiz with the local engine; the quiz is produced and no error is shown.

## Scan to quiz with a cloud key

Result: PENDING (lead, on the VM).

Check: a scan of a page runs to a quiz with a cloud key entered in the add-on; the quiz is produced and no error is shown. The cloud key is never written into this file.

## Core log check

Result: PENDING (lead, from the ops-1 notes; the notes are not in the worktree).

Checks to record. For each, the lead writes `appeared` or `did not appear` from the observed core log:

- Old-section warning: whether the core log shows the warning for an old section of the host file. Expected after ops-1: did not appear.
  - Observed: PENDING (lead fills in: appeared / did not appear)
- `secret_blocked` line: whether the core log shows a `secret_blocked` line for the fixed scan prompts. Expected: did not appear.
  - Observed: PENDING (lead fills in: appeared / did not appear)

Both observed fields stay PENDING until the lead copies them from the ops-1 notes. Until then this check is not done.

## Privacy

This file holds no key, token or page text. Keep it that way when the lead fills in results.
