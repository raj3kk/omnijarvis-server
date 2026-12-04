---
name: whatsapp-messaging
description: Read WhatsApp messages, draft replies, and send with approval. Use when the user asks what someone said on WhatsApp or wants a reply sent.
allowed-tools: whatsapp-messages, whatsapp-send
gate: approval
origin: catalog
category: communication
tier: pro
---

WhatsApp messaging for the user's own WhatsApp account: read what someone said, draft a reply, and send it only after the user approves the exact text.

Status: the catalog seed lands first (migration 0019); the tools this skill calls arrive with the 1.30.0 generic-agent core (one-tool-table fix). Installing now records the skill; execution follows the app release.

When to use: the user asks what a contact or group said on WhatsApp, wants a reply drafted, or wants a message sent to someone on WhatsApp.

Steps:
1. Read the request literally. A read needs only who said what; a draft needs the recipient and the points to cover; a send needs the recipient plus the exact text.
2. Read the newest messages for the named chat first and quote the sender and the words back to the user before acting on any of them.
3. Draft the exact text and show it to the user. Nothing is sent unseen.
4. Send only after the user's yes, only to the person they named, only the text they approved.
5. After sending, report what was sent, to whom, and when.

Paths: (a) the free path is the notification listener plus Accessibility reply — it reads WhatsApp notifications and replies through the phone's own UI automation, no key, no per-message cost; (b) the official path is the Meta Cloud API (the Flow99 number is already Cloud-API-connected) — per-message cost applies and message templates need Meta approval (user-side, weeks). Ship (a) first; never block on (b).

Limits: WhatsApp only — no SMS. No message is ever sent without the approved text. A request to message someone the user cannot name is refused plainly. If WhatsApp is not reachable on the phone, say so and stop. Group messages are one recipient list the user confirms.
