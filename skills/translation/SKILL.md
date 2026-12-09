---
name: translation
description: Translate text between languages, on-device and offline once the language pack is there. Use when the user says "ye Hindi me translate karo" or asks what something means in another language.
allowed-tools: translate-text
gate: none
origin: catalog
category: communication
tier: free
---

# Translation

Use this skill when the user asks Jarvis to translate: "ye Hindi me translate karo", "'good morning' ka Hindi kya hai", or any text in one language that he wants in another.

## Steps

1. Work out the text and the target language. If either is unclear, ask once instead of guessing.
2. Detect the source language on the phone if he did not name it.
3. Translate on-device. The first use of a language downloads its pack once, on Wi-Fi only; if the pack is missing, say so honestly and offer the download instead of guessing.
4. Report the translation exactly, with the language names. Never present a guess as a translation.

## Limits

- Translation is on-device and offline once the pack is there. It never sends the text to a server.
- "Hinglish" has no model: if the user asks for Hinglish, say so honestly instead of silently translating to Hindi (Devanagari).
- Long text is translated in pieces (500 characters at a time); a very long text is split and the skill says so.
