---
name: task-control
description: Check the status of Jarvis's running plans and long LOOP tasks, resume one, or stop one on request. Use when the user asks where his work stands, wants a task resumed, or wants a task stopped.
allowed-tools: plans-list, plans-cancel, plans-resume
gate: confirm
origin: catalog
category: productivity
tier: free
---

# Task Control (Plans + LOOP Tasks)

Use this skill when the user asks "mera kaam kahan tak pahuncha?", "task khatam hua?", "kaam roko", "kaam dobara shuru karo", or wants the status of a running plan or long LOOP task.

## Steps

1. List the current plans and LOOP tasks with their goal, their current step, and their state (running, waiting for approval, parked, failed, or done).
2. For a status question, report the goal, the last completed step, and what is happening now. Never claim a task is done unless its DONE evidence exists.
3. For a resume request, resume the named task from where it stopped (RESUME_TASK) and report that it resumed and which step it is on. A discarded task cannot be resumed — say so.
4. For a stop request, confirm which task to stop, then cancel it and report that it stopped and which step it stopped on.
5. If a task is waiting for the user's approval, say exactly what it is waiting for instead of reporting it as stuck.
6. If a task failed, report the exact failure and the step it failed on. Never hide a failure behind "almost done".

## Limits

- Only one plan runs at a time today. A new command can overwrite the old plan, so always name the task when reporting status.
- LOOP tasks survive the app being killed: TaskRegistry persists every task with its steps, so a killed task can be resumed from the Work tab or by voice (RESUME_TASK) and reported after a restart.
- Stopping a task is final for that run, but the task record stays: restart it from the Work tab (RESTART) or resume it if it was only parked. A discarded task cannot be resumed.
- Cancelling needs confirmation, because work in progress is lost.
