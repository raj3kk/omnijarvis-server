---
name: phone-health
description: Check the phone's health: battery, storage, memory, crashes, and diagnostics. Use when the user asks how the phone is doing or why something is slow.
allowed-tools: diagnostics-read
gate: none
origin: catalog
category: device
tier: free
---

# Phone Health / Diagnostics

Use this skill when the user asks "phone kaisa hai?", "battery kitni hai?", "storage kitna bacha hai?", "app slow kyun hai?", or wants the diagnostic log and crash history read.

## Steps

1. Work out what the user wants: battery, storage, memory, a crash, or a general health check.
2. Read the on-device diagnostics: battery level and health, storage used and free, memory samples, and the recent diagnostic log lines.
3. Report the numbers plainly with the time they were taken. For a general check, give battery, storage, and memory in three short lines.
4. For a crash question, read the last recorded crash (class, message, and top frames only) and report it exactly. If there is no crash recorded, say so; a clean log proves nothing by itself, so never claim "everything is fine" from an empty log alone.
5. If a number looks wrong (for example storage nearly full), say what to do about it in one line and stop.

## Limits

- Read-only. This skill never changes a setting, never clears storage, and never kills an app. Fixes go through the device-control skill with confirmation.
- Diagnostics contain only technical lines (classes, messages, memory numbers). No personal content is read or reported.
- A diagnostic dump with no crash in it does not prove a feature works. Never use it to declare a bug fixed.
