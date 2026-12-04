---
name: task-control
description: Check the status of Jarvis's running plans and long LOOP tasks, and stop one on request. Use when the user asks where his work stands or wants a task stopped.
allowed-tools: plans-list, plans-cancel
gate: confirm
origin: catalog
category: productivity
tier: free
---

# Task Control (Plans + LOOP Tasks)

Use this skill when the user asks "mera kaam kahan tak pahuncha?", "task khatam hua?", "kaam roko", or wants the status of a running plan or long LOOP task.

## Steps

1. List the current plans and LOOP tasks with their goal, their current step, and their state (running, waiting for approval, parked, failed, or done).
2. For a status question, report the goal, the last completed step, and what is happening now. Never claim a task is done unless its DONE evidence exists.
3. For a stop request, confirm which task to stop, then cancel it and report that it stopped and which step it stopped on.
4. If a task is waiting for the user's approval, say exactly what it is waiting for instead of reporting it as stuck.
5. If a task failed, report the exact failure and the step it failed on. Never hide a failure behind "almost done".

## Limits

- Only one plan runs at a time today. A new command can overwrite the old plan, so always name the task when reporting status.
- LOOP tasks do not survive the app being killed: there is no persisted record, so a killed LOOP task cannot be resumed or reported. Say so honestly when the user asks about a task that died with the app.
- Stopping a task is final for that run. A stopped task does not resume on its own; the user must start it again.
- Cancelling needs confirmation, because work in progress is lost.
