---
name: upi-helper
description: Track spending from on-device bank SMS notifications and open UPI payment links in the user's own UPI app. Use when the user asks how much he spent or wants to pay someone by UPI.
allowed-tools: sms-read, upi-intent
gate: approval
origin: catalog
category: commerce
tier: pro
---

# UPI / Money Helper

Use this skill when the user asks "is mahine kitna kharcha hua?", "kal kitna kharcha hua?", or wants to pay someone through UPI. It reads spending from bank SMS notifications on the device and opens payment links in the user's own UPI app.

## Steps

1. For a spending question, work out the period (today, this week, this month) and read the bank SMS notifications on the device for that period.
2. Add up only the debit messages that are clearly spends, and report the total with the count of transactions and the biggest one. Name the bank or account only as it appears in the messages.
3. If no messages exist for the period, say so. Never invent a balance or a total.
4. For a payment, confirm the payee, the amount, and the purpose with the user first. Then open the UPI payment link in the user's own UPI app and stop. Jarvis never completes the payment itself.
5. Report what was opened and let the user confirm in his UPI app. Never claim a payment succeeded unless the user confirms it.

## Limits

- No auto-pay, ever. Jarvis never moves money, never enters a UPI PIN, and never stores bank credentials. Money always needs the user's separate explicit approval, and the payment itself always happens in the user's own UPI app.
- No balance fetch without the user's bank app. Only SMS notifications on the device are read, and they never leave the phone.
- If the SMS permission is not granted, ask once and stop; do not work around it.
