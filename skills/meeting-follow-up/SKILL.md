---
name: meeting-follow-up
description: Use after a meeting when the user shares notes/transcript: "meeting ke notes se kaam nikalo". NOT for scheduling a new meeting.
version: 1.0.2
trigger: meeting
allowed-tools: gmail-send, drive-upload
gate: approval
origin: catalog
category: communication
tier: pro
---
Meeting follow-up from a transcript or notes: decisions, owners, action items and a recap the user can send.

When to use: after a meeting, when the user shares notes or a transcript and wants the follow-up written.

Steps:
1. Read the transcript or notes fully. A decision is recorded only when the text states it. A guess is labelled as a guess.
2. List every action item with its owner and its due date. An item with no owner is flagged, not assigned.
3. Write the recap: decisions first, then action items, then open questions. Keep it short enough to send.
4. Sending the recap (email or in-app message) needs the user's yes on the exact text and the exact recipients.

Limits: no transcript, no follow-up. The agent never invents attendees, decisions or dates. A recording is transcribed only from the audio the user provided.
