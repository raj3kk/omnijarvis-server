---
name: reminders
description: Set exact-time local reminders and list or cancel them, on-device. Use when the user asks to be reminded at a time or on a day.
allowed-tools: schedule-reminder, reminders-list
gate: confirm
origin: catalog
category: productivity
tier: free
---

Exact-time local reminders, on-device: "kal subah 8 baje yaad dilana", "har Monday 9 baje scholarship check karo". The reminder fires on the phone itself — no hub tick, no network needed at fire time.

Status: the catalog seed lands first (migration 0019); the tools this skill calls arrive with the 1.30.0 generic-agent core (one-tool-table fix). Installing now records the skill; execution follows the app release.

When to use: the user asks to be reminded about something at a time, on a day, or on a repeating schedule; or asks what reminders are set, or cancels one.

Steps:
1. Read the request literally. A reminder needs what to be reminded about and when. A vague time gets a clarifying question first — never guess a time.
2. Show the reminder back (what + when, in the user's local timezone) and create it only after the user confirms.
3. A due reminder fires with the exact text the user gave, then stops unless a repeat was set.
4. Listing shows every pending reminder with its time. Cancelling removes only the one the user named, then confirms it is gone.

Limits: one-shot unless a repeat (daily/weekly) was set. Times are the user's local timezone unless they say otherwise. A reminder is not a plan — it fires and stops; it does not run a job. Needs the exact-alarm permission grant (one tap) and battery Unrestricted; without them the reminder may fire late, and the skill says so plainly.
