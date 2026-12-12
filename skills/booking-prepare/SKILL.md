---
name: booking-prepare
description: Use when user asks "train/flight/bus/hotel ticket book karo", booking taiyaari. NOT for Jarvis payment/PIN.
version: 1.0.0
allowed-tools: COMMON_SERVICE
gate: none
origin: catalog
category: travel
tier: free
---

# Booking Taiyaari (train / flight / bus / hotel)

Use this skill when the user wants to book: "Patna se Delhi train ticket book karo", "sasti flight chahiye", "bus ticket", "hotel book karo".

## Steps

1. Run the COMMON_SERVICE executor with the user's exact words. Route, date, class/quota and passengers are extracted in code; a missing route/date gets one honest question.
2. Search/compare card first: official source first (IRCTC for trains), then comparison sites. Landed price honesty — fare plus convenience fee, baggage, tax and cancellation terms; a cheap fare without baggage is labelled so.
3. User picks. Traveller details are readied, then Jarvis PARKS at the payment gate: the user pays in his own app/site and enters PIN/OTP/captcha himself. Jarvis never pays and never enters a PIN.
4. Train honesty: WL/RAC explained in Hinglish; Tatkal pre-staged but never machine-speed submitted (IRCTC anti-bot bans accounts). Quote re-checked before payment because prices change.
5. After booking, capture the PNR/booking id on-device (masked in lists) and offer a status watch on the existing scheduler.

## Limits

- No price or availability is invented — numbers come from the page the user sees, with source and checked-at time.
- PNR/booking ids never go to a search engine or third-party API.
