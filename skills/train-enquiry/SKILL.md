---
name: train-enquiry
description: Train PNR status, live running status and booking preparation on official NTES/IRCTC pages. Use when the user asks "PNR status batao", "train kahan hai" or "train ticket book karna hai".
allowed-tools: COMMON_SERVICE
gate: none
origin: catalog
category: travel
tier: free
---

# Train Enquiry

Use this skill when the user asks about a train: "PNR status batao", "train 12345 kahan hai", "Patna se Delhi train ticket", seat availability or fare.

## Steps

1. Run the COMMON_SERVICE executor with the user's exact words. It validates the PNR (10 digits, only with PNR context) or train number (5 digits) in code and opens the official NTES/IRCTC enquiry page in the user's own browser session at human pace.
2. Report only what the official page shows, with source and checked-at time. Chart/waitlist/RAC, delay and platform are read, never guessed.
3. Booking is prepare-only: journey and passenger details can be readied, but login, captcha and payment are always the user's step. Jarvis never pays and never enters a PIN.
4. Save the PNR/train on-device when the user asks for a watch or reminder, and re-check on the existing scheduler.

## Limits

- No unofficial rail API is used (irctc.dev is unverified) — PNRs never go to a third party or a search engine.
- IRCTC anti-bot systems deactivate suspicious accounts, so every step stays human-paced in the user's session; no machine-speed submit, Tatkal included.
- OTP and captcha are human-only. If the page asks, park and say exactly what the user must do.
- Train enquiry rides the COMMON_SERVICE executor. Until that app release lands, say plainly when the action needs the new executor instead of pretending it worked.
