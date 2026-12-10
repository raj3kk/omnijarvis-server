---
name: messaging
description: Use when the user wants a message written or sent in the Jarvis in-app chat. WhatsApp and SMS are not available in v1.
version: 1.0.1
trigger: message
allowed-tools: in-app-chat, fcm-push
gate: approval
origin: catalog
category: communication
tier: pro
---
Messaging in Jarvis means the in-app chat and FCM push. There is no WhatsApp or SMS sending in v1.

When to use: drafting a message the user wants to send, or sending an in-app message or reminder to someone the user names.

Steps:
1. Draft the exact text first and show it to the user. Nothing is sent unseen.
2. Send only after the user's yes, only to the person they named, only the text they approved.
3. After sending, report what was sent, to whom, and when.
4. A request to message someone on WhatsApp or SMS is refused plainly with the reason: Jarvis has no WhatsApp number or SMS sender in v1.

Limits: in-app chat and FCM only. No message is ever sent without the approved text. Group messages are one recipient list the user confirms.
