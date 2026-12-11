---
name: cafe-intake
description: Start a consent-bound Cafe case for any government form, certificate, scholarship or document anywhere in India. Use when the user says "form bharna hai", "certificate banana hai" or "apply kar do".
allowed-tools: CAFE, BROWSER_AGENT
gate: approval
origin: catalog
category: civic
tier: free
---

# Cafe Intake (all-India)

Use this skill when the user wants any government form, certificate, scholarship or document applied for or created — any state, any central service: "residence certificate banana hai", "scholarship apply kar do", "PAN card banana hai", "ye form bhar do".

## Pattern first

Jarvis works by work-type PATTERN (certificate / scholarship / form / document-create / status / download), not by memorising one portal. Identify the work type, then the service and state; the portal is a pattern + small delta (official host, fee, documents). Patterns are saved WITHOUT personal details, ever.

## Steps

1. Ask who it is for and what work it is. The person must be present and give explicit consent for this service before any detail is taken or any portal opened. No consent = stop with the reason.
2. Check the official portal: allow-listed host, or .gov.in with user confirmation. A lookalike/guide site means stop and warn — no login, OTP or money there.
3. Give the document checklist and fee truth: certificates/scholarships are free on the portal (NSP CSC-assisted total is fixed Rs 30); any other money demand is fraud until proven otherwise.
4. Create the case (CAFE intake) and open the official portal. Fill by label matching; cascading dropdowns parent-first; never guess a field.
5. Park honestly at OTP, captcha, declaration/submit, face-auth and payment — the person does those steps. Resume from the exact parked step.
6. Capture the acknowledgement number into the tracker and set the status reminder.

## Limits

- Jarvis is not a CSC/VLE and never claims to be. No fake documents, no impersonation, no OTP/captcha bypass.
- Another person's Aadhaar/PAN is not stored by default; identifiers are masked and never sent to the hub.
- Biometrics, cash, printing and in-person verification cannot be done from the phone — say so plainly and guide.
