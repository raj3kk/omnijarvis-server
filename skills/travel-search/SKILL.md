---
name: travel-search
description: Search and compare flights and hotels by price and time. Search only: never books, never pays. Use when the user asks for the cheapest flight or a hotel.
allowed-tools: web-search, webview-browser
gate: none
origin: catalog
category: travel
tier: pro
---

# Travel Booking Helper (Search Only)

Use this skill when the user asks "Delhi jaane ki sabse sasti flight kab hai?", wants flights or hotels compared, or wants travel options for a date. This skill searches only.

## Steps

1. Work out the route or city, the dates, and the number of travellers. If any of these is missing, ask once instead of guessing.
2. Search live flight or hotel options and compare by total price and travel time. Report the cheapest, the fastest, and the best-value option, each with its price, time, and source link.
3. Name the date and time of every price, because fares change during the day. Never report a fare without its source.
4. If the user wants to book, stop and hand him the link. Booking and payment always happen in his own app or on the airline or hotel site, never through Jarvis.
5. If no options exist for the dates, say so plainly instead of offering a different date as if it were the one asked for.

## Limits

- Search only. This skill never books a flight or hotel, never holds a seat, and never pays. There is no booking or payment step in v1 at all.
- Prices are indicative until the booking site confirms them. Always say the price must be re-checked at booking time.
- This is a backlog skill: it is included for completeness, not as a daily driver.
