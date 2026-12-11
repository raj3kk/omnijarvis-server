---
name: scheduling
description: Use when the user asks "kal meeting laga do", "free kab hoon", wants an event made or cancelled. NOT for alarms/reminders.
version: 1.0.2
trigger: schedule
allowed-tools: calendar-events
gate: confirm
origin: catalog
category: productivity
tier: free
---
Calendar scheduling through the hub routes /api/google/calendar/events (GET to list, POST to create).

When to use: checking what is free, creating an event, cancelling one the user named.

Steps:
1. Ask for what is missing before creating anything: title, start, end and who is invited. Never guess a time.
2. List events for the requested day first so a new event never double-books silently. If it overlaps, say so and ask.
3. Create the event, then read it back and confirm the title, time and attendees to the user.
4. Cancel only the exact event the user named. Read the event back before cancelling and confirm after.

Limits: Google Calendar only, the connected account only. Times are the user's local timezone unless they say otherwise. No recurring-series edits in v1, one event at a time.
