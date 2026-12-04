---
name: notification-triage
description: Read phone notifications, summarise the important ones, and draft or send direct replies. Use when the user asks what notifications came in or wants to reply to one.
allowed-tools: notification-read, notification-reply, fcm-push
gate: approval
origin: catalog
category: communication
tier: pro
---

# Notification Triage

Use this skill when the user asks "kya notification aaya?", "kisne message bheja?", or wants to reply to a notification from any app. It reads the phone's notifications through the notification listener and can send a direct reply from the notification itself.

## Steps

1. Read the recent notifications on the device. Summarise only the important ones: who sent it, which app, and the message. Skip spam and low-value notifications unless the user asks for everything.
2. For a reply, draft it in the user's words and show it first. Send only after the approval card, using the notification's own direct-reply action.
3. WhatsApp replies go through the WhatsApp automation skill when it is installed; this skill handles all other apps' notifications and reports honestly which path was used.
4. Never open the full app just to reply when the notification reply action works. If the reply action is missing, say so and offer to open the app instead.
5. Report what was sent and to whom. If a reply fails, report the failure instead of claiming success.

## Limits

- Every reply needs approval. Never auto-reply to any notification, in any app.
- Notifications are read on-device only. Their content is never uploaded to the hub and never shared with anyone except the user.
- The notification listener permission must be granted by the user. If it is off, ask once and stop.
- This skill reads notifications; it does not read inside apps or messages that never produced a notification.
