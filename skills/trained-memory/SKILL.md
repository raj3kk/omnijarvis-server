---
name: trained-memory
description: Remember what the user teaches Jarvis (text, links, PDFs, photos), recall it later, and forget it on request. Use when the user says "yaad rakhna", "maine kya sikhaya tha?", or "bhool jao".
allowed-tools: docs-ingest, docs-extract, memory-store, memory-recall
gate: confirm
origin: catalog
category: productivity
tier: free
---

# Trained Memory

Use this skill when the user teaches Jarvis something ("yaad rakhna"), asks what he taught ("maine kya sikhaya tha?"), or asks Jarvis to forget something ("ye bhool jao"). It covers the Trained tab: text, link, PDF, and photo ingestion plus on-device document memory and hub memory.

## Steps

1. For teaching: take the text, link, PDF, or photo the user gave, ingest it, and confirm what was stored with its title. For a photo, say that text is read by OCR and may miss handwriting.
2. For recall: search the trained documents and hub memory for the question, then answer only from what was actually found, quoting the source title. If nothing matches, say "maine ye nahi sikhaya" instead of answering from general knowledge without saying so.
3. For forgetting: find the exact item by title, confirm it with the user, then delete it from the device and the hub and confirm the deletion.
4. Never mix trained memory with web results silently. If an answer comes from the web rather than from what the user taught, say so.
5. If ingestion fails (a PDF that cannot be read, a dead link), report the failure and do not claim the item was stored.

## Limits

- Trained memory is the user's own teaching. It is never shared with anyone else and never used to answer other people.
- Forgetting is permanent. Always confirm the exact title before deleting.
- OCR on photos can misread text, especially handwriting. Never present OCR text as exact without the caveat.
- Hub memory sync needs the hub to be reachable. If the hub is down, the item stays on-device only: say so.
