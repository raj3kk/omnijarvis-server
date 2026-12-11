---
name: place-discovery
description: Use when the user asks "paas me achha khana batao", where to go or what is nearby. NOT for online shopping.
version: 1.0.2
trigger: place
allowed-tools: web-search, maps-link
gate: none
origin: catalog
category: research
tier: pro
---
Finding places (restaurants, cafes, shops, parks, attractions, services) by web research plus a Maps link.

When to use: the user asks where to go, what is nearby, or which place is best for a need.

Steps:
1. Ask for the area and the need (cuisine, budget, timing) when the user did not give them.
2. Search the web for candidates and verify each one on its own site or Maps listing: address, hours and phone.
3. Compare at most five places on the same points: distance, hours, price signal and what people say about it.
4. Give the shortlist with a Maps link per place. Hours and prices are stated as last-checked, with the date.

Limits: Jarvis has no live Places API in v1, so hours and prices are verified from the web, never from memory. A place that cannot be verified is marked unverified.
