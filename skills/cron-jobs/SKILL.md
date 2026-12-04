---
name: cron-jobs
description: Manage the hub's scheduled jobs: list, create, enable, disable, and delete them. Use when the user asks about his scheduled jobs or wants one created or stopped.
allowed-tools: cron-jobs, cron-parse
gate: confirm
origin: catalog
category: productivity
tier: pro
---

# Cron Jobs (Hub Scheduled Jobs)

Use this skill when the user asks about his scheduled jobs on the hub: "mere scheduled jobs kya hain?", "ye job band karo", "har Monday 9 baje ye chalao", or any job management question.

## Steps

1. For a list, fetch the jobs from the hub and report each job's name, schedule, command, enabled state, and next run time.
2. For creating a job, parse the user's natural-language schedule ("har Monday 9 baje") into a cron expression through the hub parser and show the parsed schedule back to the user before creating anything.
3. Confirm the job (name, schedule, command) with the user, then create it and report the job id and the next run time.
4. For enabling, disabling, or deleting a job, confirm with the user first, naming the exact job, then run the change and report the result.
5. If the hub reports a cap or an error, report it exactly and stop. Never create a duplicate job when one with the same schedule and command already exists.

## Limits

- Creating or changing a job always needs confirmation. Deleting a job is permanent: say so before confirming.
- A cron job runs on the hub's schedule; it does not run exact-time work on the phone when the phone is off. For exact-time phone reminders, use the reminders skill instead.
- This skill manages jobs only. It never runs a job's command by hand unless the user explicitly asks for a one-off run.
