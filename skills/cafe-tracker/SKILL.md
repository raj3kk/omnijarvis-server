---
name: cafe-tracker
description: Track Cafe applications: status, acknowledgement, parked steps, next-check dates. Use when the user asks "mera certificate kahan tak pahuncha" or "application status batao".
allowed-tools: CAFE, BROWSER_AGENT
gate: confirm
origin: catalog
category: civic
tier: free
---

# Cafe Tracker

Use this skill when the user asks about an application's status: "mera certificate kahan tak pahuncha", "scholarship ka status", "ack number kya tha", "kaun se case chal rahe hain".

## Steps

1. Read the case from the tracker first (CAFE list/status) — answer from the record, do not open a portal unnecessarily.
2. Name the person, service, status, ack number and next-check date. If a step is parked (OTP/captcha/payment/declaration/documents), say exactly what is waiting and on whom.
3. If the user wants a live status check, open only the official track page; captcha/OTP is the person's step. Update the tracker with what the portal showed — never invent a status.
4. Deadline nudges: RTPS appeal window, scholarship institute-verification date, defective-application fix window. Reminders carry no identifiers.

## Limits

- Status comes from the tracker record or the official portal read live — never guessed.
- Per-person delete erases that person's cases and files with counts; it always confirms first.
