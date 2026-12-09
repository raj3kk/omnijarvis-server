---
name: saved-routines
description: Save and run repeating routines on a time, place, or event trigger ("roz subah 7 baje X karo", "ghar pahunchte hi Y karo") and reuse learned patterns. Use when the user asks Jarvis to do the same thing on a schedule or to remember a repeated task.
allowed-tools: routine-store, routine-run, web-search
gate: confirm
origin: catalog
category: productivity
tier: free
version: 1.1.0
---

# Saved Routines

Use this skill when the user says "roz subah 7 baje ye karo", "har Monday ko ye karo", "ghar pahunchte hi ye karo", "battery low hote hi ye karo", or asks Jarvis to remember a task he repeats, and when he asks to run, list, or stop a saved routine.

## Steps

1. Understand the routine: what it does (the user's own words) and when it fires — a time ("roz subah 7 baje", "har Monday 9 baje", "kal 6 baje ek baar"), a place ("ghar pahunchte hi", with coordinates or a saved home address), or an event ("battery low hote hi"). Repeat the routine back to the user and confirm it before saving.
2. Save the routine with its name, its trigger, and its command. A routine is one command + one trigger; when it fires, Jarvis replays that command through the normal chain, so every gate and approval applies unchanged.
3. To run a routine, replay its command and report the result. If a step needs the user's approval (a payment, an OTP, a captcha, a lock), it asks at run time — a routine never completes a sensitive step silently.
4. To list routines, show each routine's name, trigger, and command. To stop or delete one, confirm with the user first, then disable or delete it and say so.
5. Learned patterns count here too: if Jarvis has learned a repeated sequence from the user's own past commands, offer it as a routine to save instead of running it unasked.

## Limits

- Creation validates structure only (name, trigger, command present and the trigger parseable). A keyword refusal at creation would false-positive on reminders ("UPI payment yaad dilao" is a reminder, not a payment) — the run-time gate is the real safety.
- Time routines fire on exact alarms on the phone. If the phone is off at the scheduled time, the routine runs on the next catch-up check and says it is late.
- A location routine needs the location permission, asked once at creation. "Home" needs a saved home address or explicit coordinates; if geocoding fails, say so honestly instead of saving a broken routine.
- A routine firing during an active Live session is skipped (the phone cannot take a text command while live); the alarm does not retry.
- Never save a routine the user did not ask for, and never run a routine outside its schedule without being asked.
