---
name: email-management
description: Use when the user asks "email check karo", "mail ka jawab likho", wants a reply drafted or mail sent. NOT for WhatsApp/SMS messages.
version: 1.0.2
trigger: email
allowed-tools: gmail-messages, gmail-send
gate: approval
origin: catalog
category: communication
tier: free
---
Email management for the user's connected Gmail account (hub routes /api/google/gmail/messages and /api/google/gmail/send).

When to use: finding an email, drafting a reply, sending mail the user asked for, summarising a thread.

Steps:
1. Read the request literally. A search needs only a query. A draft needs recipient, subject and the points to cover. A send needs all three plus the user's explicit yes on the exact text.
2. Search first with the messages route. Read the newest matching messages and quote the sender, date and subject back to the user before acting on any of them.
3. Drafts are shown to the user first and sent only after they approve the exact text. Never send a draft the user has not seen.
4. Summaries keep numbers, dates, links and action items verbatim and say which message each fact came from.

Limits: Gmail only, the connected account only. No other mailbox. Attachments are listed, never silently downloaded. If Gmail is not connected, say so and stop.
