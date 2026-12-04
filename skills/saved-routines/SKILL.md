---
name: saved-routines
description: Save and run repeating routines ("har Monday ko X karo") and reuse learned patterns. Use when the user asks Jarvis to do the same thing on a schedule or to remember a repeated task.
allowed-tools: routine-store, routine-run, web-search
gate: confirm
origin: catalog
category: productivity
tier: free
---

# Saved Routines

Use this skill when the user says "har Monday ko ye karo", "roz subah ye sab karo", or asks Jarvis to remember a task he repeats, and when he asks to run, list, or stop a saved routine.

## Steps

1. Understand the routine: what steps it has, and when it repeats (daily, weekly on a day, or on demand). Repeat the routine back to the user and confirm it before saving.
2. Save the routine with its trigger phrase, its steps, and its schedule. A routine is only a saved list of steps; it runs each step through the skill that owns that step.
3. To run a routine, execute its steps in order, reporting progress after each step. If a step fails, stop, report the failure, and do not silently skip it.
4. To list routines, show each routine's trigger phrase and schedule. To stop one, confirm with the user first, then disable it and say so.
5. Learned patterns count here too: if Jarvis has learned a repeated sequence from the user's own past commands, offer it as a routine to save instead of running it unasked.

## Limits

- A routine never runs a step its own skill would refuse. A routine that includes a send, a purchase, or a delete still needs that step's own approval at run time.
- Routines are not exact-time alarms on their own: exact-time firing needs the reminders skill (AlarmManager) or a hub cron job. If the phone is off at the scheduled time, the routine runs on the next catch-up check and says it is late.
- Destructive file actions inside a routine are held in the 24-hour undo window (trash hold) where that platform safety net exists; without it, the routine must ask before deleting.
- Never save a routine the user did not ask for, and never run a routine outside its schedule without being asked.
