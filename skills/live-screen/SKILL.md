---
name: live-screen
description: Read what is on the phone's screen right now (OCR snapshot) and describe it. Use when the user asks what is showing on his screen.
allowed-tools: live-screen-read
gate: none
origin: catalog
category: device
tier: pro
---

# Live Screen (Eyes on Screen)

Use this skill when the user asks "screen par kya dikh raha hai?", "ye screen padho", or wants Jarvis to read the text currently visible on his phone.

## Steps

1. Take a snapshot of the current screen and read its text with OCR, plus the app that is in front.
2. Describe what is showing: the app name, the main heading or content, and any important text. Keep it short and in reading order.
3. If the user asked about something specific on the screen (a price, a code, a message), read that exact value and quote it.
4. If the screen is blank, locked, or unreadable, say so plainly instead of guessing what should be there.
5. Never act on what is on the screen (tap, type, send) unless the user explicitly asks. Reading is not permission to act.

## Limits

- Read-only snapshots. This is not a live video feed and not a remote-control session: Jarvis reads one screen at a time when asked.
- OCR can misread text, especially small or stylised text. Quote uncertain text with the caveat that it may be misread.
- The live-screen feed to the hub is not a fully live stream (parity audit: live screen is still missing in track B). Never claim the hub is watching the screen live.
- Screen content can contain private information (messages, codes, accounts). It is never uploaded or shared with anyone except the user, and it is never spoken aloud unless the user asks.
