---
name: weather-news
description: Weather + the day's headlines for a city, no key needed. Use when the user asks "mausam kaisa hai" or "aaj ki khabrein sunao".
allowed-tools: WEATHER_NEWS
gate: none
origin: catalog
category: research
tier: free
---

# Weather News

Use this skill when the user asks about the weather or the day's headlines: "Patna ka mausam batao", "aaj baarish hogi?", "aaj ki khabrein sunao", or "Delhi me kitni garmi hai".

## Steps

1. Work out which city the user means. If he named one, use it; if he did not, use the saved city from the last weather request; if there is no saved city, ask once instead of guessing.
2. Fetch the weather deterministically (Open-Meteo geocoding + forecast — no key, no account): current temperature and condition, today's high/low, and the next 3 days.
3. Fetch the day's headlines (Google News RSS, India, Hindi) — best effort: if headlines fail, the weather still answers.
4. Report in Hinglish: city + current temperature and condition first, then today, then the next 3 days, then the headlines with their sources.
5. Save the city that worked, so the next request without a city reuses it.

## Limits

- Never invent a temperature, a condition, or a headline. A number comes from Open-Meteo or it is not stated; a headline comes from the RSS feed or it is not stated.
- The city is a name, not a GPS fix — the phone has no location permission for this skill, and the skill never asks for one.
- Headlines are best-effort. When the feed is down, say so and give the weather anyway.
- Weather rides the 1.36.18 executor (WEATHER_NEWS action). Until that release lands, the skill says plainly when an action needs the new executor instead of pretending it worked.
