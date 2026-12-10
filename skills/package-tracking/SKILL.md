---
name: package-tracking
description: Track parcels from shipment SMS — carrier + status from the phone's own messages, no key needed. Use when the user asks "mera parcel kahan hai" or "track my package".
allowed-tools: PACKAGE_TRACKING
gate: none
origin: catalog
category: commerce
tier: free
---

# Package Tracking

Use this skill when the user asks about a parcel or delivery: "mera parcel kahan hai", "track my package", "Amazon wala order kab aayega", or "saare parcels dikhao".

## Steps

1. If the user named an AWB / tracking number, look it up in the stored parcels first. If it is stored, report the carrier + last status + when it was last seen.
2. If no AWB was named (or it is not stored), scan the phone's shipment SMS (last 90 days): a message counts as a shipment only when it has an AWB-shaped token AND a shipment keyword or a carrier sender. Bank and OTP messages never count.
3. Report each parcel as: carrier + AWB + status + last seen. At most 10 lines. If nothing is found, say plainly that no shipment SMS was found — never invent a parcel, a status, or a delivery date.
4. If the user asks to open the carrier's tracking page, open only the carrier's own homepage (India Post, Delhivery, Amazon, Flipkart, Blue Dart, DTDC, Ecom Express, XpressBees). Never invent a deep link with the AWB in it.

## Limits

- v1 is SMS-parse only: there is NO live carrier tracking API — no carrier key or account is connected, so the status is the last shipment SMS, not a live lookup.
- The status comes from the SMS text (DELIVERED / OUT_FOR_DELIVERY / IN_TRANSIT / SHIPPED / DELAYED / RETURNED / PICKED_UP). If the SMS text has no status word, the status is UNKNOWN and the message is shown, not guessed.
- Reading SMS needs the phone's SMS permission, asked once when missing. SMS bodies are never stored — only the AWB, carrier, status, and last-seen time.
- Package tracking rides the 1.49.0 executor (PACKAGE_TRACKING action). Until that release lands, the skill says plainly when an action needs the new executor instead of pretending it worked.
