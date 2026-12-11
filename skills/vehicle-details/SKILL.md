---
name: vehicle-details
description: Vehicle details by number plate from official Parivahan/VAHAN (masked owner, insurance/PUC/fitness expiry) with expiry reminders. Use when the user asks "gaadi ka number dal ke details batao" or about RC/challan/insurance expiry.
allowed-tools: COMMON_SERVICE
gate: none
origin: catalog
category: travel
tier: free
---

# Vehicle Details

Use this skill when the user asks about a vehicle by number plate: "BR11AB1234 ki details", RC status, challan, insurance or PUC expiry.

## Steps

1. Run the COMMON_SERVICE executor with the user's exact words. It validates the Indian plate format in code and opens Parivahan "Know Your Vehicle Details" (official MoRTH/VAHAN) in the user's browser session.
2. The mobile OTP and captcha on Parivahan are the user's step, always. Park and say so plainly; never read, ask for, or auto-fill an OTP, and never solve a captcha silently.
3. Report only what the official page shows: vehicle class, fuel, registration date, RTO, insurance/PUC/fitness validity, hypothecation. Owner name is partly masked by design.
4. For the user's own vehicle, save the plate on-device and set an expiry reminder when the user gives the insurance/PUC date.

## Limits

- Full owner name, address and phone are NOT public and are never promised. Anyone claiming them is in the grey zone.
- Plate lookups stay on-device; nothing is sent to the hub or a third-party API.
- Vehicle details ride the COMMON_SERVICE executor. Until that app release lands, say plainly when the action needs the new executor instead of pretending it worked.
