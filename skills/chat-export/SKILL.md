---
name: chat-export
description: Export the chat to a file — PDF, Text, or JSON. Use when the user says "chat export karo".
allowed-tools: chat-export
gate: none
origin: catalog
category: productivity
tier: free
---

# Chat Export

Use this skill when the user asks Jarvis to export the chat: "chat export karo PDF me", "current section export karo Text me", or "chat export karo JSON me".

## Steps

1. Work out the format the user wants (PDF, Text, or JSON). If he did not name one, ask once instead of guessing.
2. Work out the scope: the current section by default, or the whole chat if he asked for it. The current section exports only that section — other sections' messages never leak into it.
3. Build the file on the phone (same file and folder as the Command tab export, JarvisExports) and hand it to the user through the export card (Share / Save).
4. Report the file name and size, and confirm it is ready.
5. If the chat is empty, say so instead of making an empty file.

## Limits

- Export is on-device only. The file never leaves the phone except when the user shares or saves it himself.
- Verbatim export covers the live 80 messages plus the archive up to 500. Older turns survive only as one-line summaries, and the export says so.
- Export never includes another section's messages unless the user asked for the whole chat.
- The agent export offers PDF, Text, and JSON only — Markdown is available from the Command tab export, not from the agent (the CHAT_EXPORT gate accepts PDF, Text, and JSON).
- Chat export rides the 1.36.10 executor (CHAT_EXPORT action). Until that release lands, the skill says plainly when an action needs the new executor instead of pretending it worked.
