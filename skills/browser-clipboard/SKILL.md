---
name: browser-clipboard
description: Read the clipboard and paste it where Jarvis needs it: open a copied link, or fill a form with copied text. Use when the user says "jo copy kiya hai" or wants copied text used.
allowed-tools: clipboard-read, clipboard-paste
gate: confirm
origin: catalog
category: research
tier: pro
---

# Browser Clipboard (Read + Paste)

Use this skill when the user asks Jarvis to use something he copied: "jo link copy kiya hai use kholo", "clipboard wala text is form me bharo", or any step that needs the clipboard's content.

## Steps

1. Read the clipboard on the phone. If it is empty, say so and stop; never guess what the user meant to copy.
2. If the clipboard holds a link and the user asked to open it, open exactly that link in Jarvis's own browser and confirm the page loaded.
3. If the clipboard holds text and the user asked to fill a form, show the text and the field first, then paste it only after the user confirms.
4. After pasting, read the field back and report what landed there. If the paste did not work, say so instead of claiming it did.
5. Report what was done: the link opened, or the text pasted and where.

## Limits

- Clipboard reads work only while the app is in the foreground. Android 12+ blocks silent background clipboard reads, and Android 13+ shows the system "pasted from clipboard" notice. A background browser job cannot read the clipboard; it must ask the user to paste in the foreground.
- Never paste a password, OTP, or one-time code anywhere except the exact place the user named. The clipboard may hold something the user copied hours ago — always confirm before using it in a form or a message.
- Never send clipboard content anywhere. It is read on the phone and used on the phone only.
- Clipboard read and paste from the agent arrive with the browser full-control work. Until that lands, the skill says plainly when a step needs the missing piece instead of pretending it worked.
