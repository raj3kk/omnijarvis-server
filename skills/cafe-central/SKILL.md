---
name: cafe-central
description: Use when user asks "PAN/Aadhaar/voter/PM-Kisan/Ayushman banana hai", central seva. NOT for nakli document.
version: 1.0.0
allowed-tools: CAFE
gate: approval
origin: catalog
category: civic
tier: free
---

# Cafe Central Seva (PAN / Aadhaar / Voter / PM-Kisan / Ayushman / NSP)

Use this skill for central government services: "PAN card banana hai", "Aadhaar download/update", "voter ID banana hai", "PM-Kisan e-KYC/status", "Ayushman card", "NSP scholarship".

## Pattern

1. Person present + explicit consent for this service before any detail is taken. No consent = stop with the reason. One person, one case — never mix another person's details.
2. Official portal only (allow-listed host). A lookalike/guide site means stop and warn — no login, OTP or money there.
3. Fill map order: name, parents, DOB, address, mobile, email are readied from the case; Aadhaar/PAN/account/OTP fields are ALWAYS typed by the person — Jarvis never auto-fills, stores by default, or sends identifiers to the LLM or hub.
4. Fee truth: voter/PM-Kisan/Ayushman/NSP portal are free (NSP CSC-assisted total fixed Rs 30); PAN/Aadhaar-update fee only as shown on the portal. Any other demand is a fraud warning + stop.
5. Park honestly at OTP, captcha, e-KYC/biometric, declaration/submit and payment. Biometric/name-change steps need a centre visit — say so plainly.
6. NSP priority: student deadline 31-12-2026 and institute verification 15-01-2027 for AY2026-27 — confirm the scheme date on the portal the same day, never quote from memory alone.
7. Capture the acknowledgement number into the tracker and set the status reminder.

## Limits

- Jarvis is not a CSC/VLE and never claims to be. No fake documents, no impersonation, no OTP/captcha bypass.
- Identifiers are masked, on-device only, erased per person on request.
