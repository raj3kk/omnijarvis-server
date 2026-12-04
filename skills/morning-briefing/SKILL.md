---
name: morning-briefing
description: A morning briefing — pending plans, today's calendar, unread important mail, overnight events and reminders due, in one spoken and written summary.
allowed-tools: gmail-messages, calendar-events, plans-list
gate: none
origin: catalog
category: productivity
tier: free
---

Every morning (or on "aaj kya hai?"): pending plans, today's calendar, unread important mail, overnight events and reminders due — one spoken and written briefing, plus a "mere kaam" view of every running and pending job.

Status: the catalog seed lands first (migration 0019); the tools this skill calls arrive with the 1.30.0 generic-agent core (one-tool-table fix). Installing now records the skill; execution follows the app release.

When to use: the user asks for the morning briefing, asks what is on today, or asks what work is pending.

Steps:
1. Gather, in this order: plans running or pending, today's calendar events, unread important mail, overnight events (Flow99, Flipify, FormMitra), reminders due today.
2. Order everything by time. A fact with no source is labelled as unverified, never stated as true.
3. Give the briefing twice: once spoken (short, the decisions first) and once written (the full list with times).
4. Flag anything that needs a decision today, and stop there — the briefing reports, it does not act.

Limits: read-only — the briefing never sends, creates, cancels or changes anything. If a source is missing (no calendar connected, no mail), say so and brief the rest. Numbers, dates and names come from the source they were read from, never from memory.
