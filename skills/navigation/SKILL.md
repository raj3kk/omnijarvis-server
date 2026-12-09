---
name: navigation
description: Open a route in Google Maps (or the browser) for a place the user names. Use when the user says "Patna Junction ka rasta dikhao" or asks how to get somewhere.
allowed-tools: maps-open, web-search
gate: none
origin: catalog
category: travel
tier: free
---

# Navigation

Use this skill when the user asks Jarvis to show the way somewhere: "Patna Junction ka rasta dikhao", "airport ka route dikhao", or any "kaise pahunche" question.

## Steps

1. Work out the destination from the user's words. If it is unclear, ask once instead of guessing a place.
2. Work out the mode: driving by default, or walking, cycling, or bus/train if he named one.
3. Open the route in Google Maps on the phone (driving, walking, and cycling open the turn-by-turn view; bus/train opens the Maps directions page). If Maps is not installed, open the route in the browser instead.
4. Name the place and the mode in chat. Never promise an arrival time — Jarvis does not know live traffic.

## Limits

- Jarvis opens the route; it does not drive the navigation. Turn-by-turn voice guidance is the Maps app's own job.
- A vague destination ("wahan", "us jagah") gets a clarifying question, never a guessed place.
- No live traffic or ETA: the skill never reports a travel time it did not read from Maps.
