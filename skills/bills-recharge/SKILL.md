---
name: bills-recharge
description: Bill and recharge remember, remind and prepare: electricity, mobile, DTH, broadband, gas, FASTag due-date reminders and payment preparation. Use when the user asks "bijli bill yaad dilao", "recharge plan batao" or "bill bharna hai".
allowed-tools: COMMON_SERVICE
gate: none
origin: catalog
category: commerce
tier: free
---

# Bills & Recharge

Use this skill when the user asks about a bill or recharge: "bijli bill yaad dilao", "mobile recharge plan", "DTH validity", "FASTag balance", "bill bharna hai".

## Steps

1. Run the COMMON_SERVICE executor with the user's exact words. It saves the biller and consumer number on-device (masked in display), notes the amount and due date the user states, and sets a due-date reminder on the existing scheduler.
2. Live bill amount is fetched in the biller's app or the user's UPI app session — Jarvis has no Bharat Connect (BBPS) licence or API, so it never invents an amount.
3. Payment preparation: a UPI link is opened only from a real UPI ID and amount the user stated. The user pays and enters the PIN in his own UPI app. Jarvis never pays.
4. Recharge plan comparison uses an entity-built web search and reports price plus validity with source and date.
5. Warn about fake electricity-disconnection SMS/calls: never call or pay numbers from such messages.

## Limits

- No auto-pay, no PIN entry, no OTP handling, ever.
- Consumer numbers stay on-device and are masked when shown.
- Bills ride the COMMON_SERVICE executor. Until that app release lands, say plainly when the action needs the new executor instead of pretending it worked.
