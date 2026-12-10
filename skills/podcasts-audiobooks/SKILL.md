---
name: podcasts-audiobooks
description: Play, pause, resume and now-playing for podcasts and audiobooks from the phone's own media apps. Use when the user says "podcast chalao" or "continue my podcast".
allowed-tools: PODCAST_PLAY
gate: none
origin: catalog
category: device
tier: free
---

# Podcasts & Audiobooks

Use this skill when the user asks about podcasts or audiobooks: "podcast chalao", "continue my podcast", "podcast roko", "agla episode", or "kya baj raha hai".

## Steps

1. For play / pause / next / previous, use the phone's own media session (MediaSession) — the app that is already playing. No account, no permission.
2. For "continue my podcast" (resume), prefer the paused session that is already open; if none is open, replay the last podcast the user asked for; if there is no last podcast, say so instead of guessing one.
3. For "PLAY: <show>", ask the phone's podcast/audiobook apps to play the search (the user's own app handles it). If no app handles it, say so plainly. Remember the show that was asked for, so a later "continue" can replay it.
4. For "kya baj raha hai", read the active media session's title, artist, and playing state and report it.

## Limits

- No podcast account is connected in this release — the skill drives the phone's own media apps, it does not log into any podcast service. No key, no new permission.
- Media control never uses Accessibility for transport (MediaSession first, Accessibility media keys only as fallback, same as music-media).
- Podcasts ride the 1.49.0 executor (PODCAST_PLAY action). Until that release lands, the skill says plainly when an action needs the new executor instead of pretending it worked.
