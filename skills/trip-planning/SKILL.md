---
name: trip-planning
description: Use when the user asks "yatra ka plan banao", "ghumne jana hai". It never books or pays. NOT for ticket payment.
version: 1.0.2
trigger: trip
allowed-tools: web-search, calendar-events
gate: approval
origin: catalog
category: travel
tier: pro
---
Trip planning by web research plus the calendar. It plans and compares. It never books or pays anything on its own.

When to use: the user wants a trip planned, a route compared, or a stay shortlisted.

Steps:
1. Collect destination, dates, travellers, budget and interests. Plan nothing until the dates and budget are known.
2. Research transport and stays from live sources and compare like for like: total price, time, location and terms.
3. Present one itinerary with options per leg and per night, each with its price and its source.
4. Booking is a link the user opens. Payment is always the user's own explicit step, never the agent's.

Limits: no auto-booking, no payment, no saved cards. Prices are last-checked with the date, never promised.
