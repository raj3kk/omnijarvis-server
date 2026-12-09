---
name: music-media
description: Play, pause, skip and now-playing from the phone's own media apps + Spotify search. Use when the user says "gaana bajao" or "abhi kya baj raha hai".
allowed-tools: MEDIA_CONTROL
gate: none
origin: catalog
category: device
tier: free
---

# Music Media

Use this skill when the user asks about music or media on the phone: "gaana bajao", "music roko", "agla gaana", "abhi kya baj raha hai", or "Spotify par Arijit bajao".

## Steps

1. For play / pause / next / previous, use the phone's own media session (MediaSession) — the app that is already playing. No account, no permission.
2. For "kya baj raha hai", read the active media session's title, artist, and playing state and report it.
3. For "PLAY: <query>", ask the phone's music apps to play the search (the user's own music app handles it). If no music app handles it, say so plainly.
4. For "SPOTIFY: <query>", open the Spotify app's search. If Spotify is not installed, say so plainly and offer the phone's own player instead.
5. If nothing is playing and the user asks for transport (pause/next), say so instead of pretending.

## Limits

- No Spotify account is connected in this release — the skill opens the Spotify app, it does not log into Spotify. A Spotify Web API connector is not built.
- No account, no key, no new permission. Media control never uses Accessibility.
- Music rides the 1.36.18 executor (MEDIA_CONTROL action, MediaSession first, Accessibility media keys as fallback). Until that release lands, the skill says plainly when an action needs the new executor instead of pretending it worked.
