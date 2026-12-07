---
name: browser-history
description: Show Jarvis's browser history, reopen a page from it, or clear it. Use when the user says "history dikhao", "kal wala page phir kholo", or "history saaf karo".
allowed-tools: history-list, history-open, history-delete, history-clear
gate: confirm
origin: catalog
category: research
tier: pro
---

# Browser History

Use this skill when the user asks about pages Jarvis visited: "history dikhao", "kal wala page phir kholo", "is site ko history se hatao", or "history saaf karo".

## Steps

1. List recent pages newest-first, with each page's title, URL, and visit time. Say how many entries there are.
2. Reopen the page the user names, in the active tab or a new tab as he asks, and confirm the page loaded.
3. Delete one entry only when the user names it. A deleted entry is gone from history; say so.
4. Clear all history only after the user confirms it. Clearing is permanent and cannot be undone.
5. If history is empty, say so plainly instead of listing anything.

## Limits

- History is on-device only. It is never synced to the hub, never uploaded in any training payload, and never included in diagnostics. History records URL, title, and visit time only — never page content, form data, or cookies.
- History keeps the last 500 entries. Older entries drop off silently; the skill never claims to have a page older than what is stored.
- Clearing history is permanent. Confirm the exact action before doing it.
- Browser history arrives with the 1.34.0 browser work. Until that lands, the skill reports what the app has and says plainly when an entry is missing instead of pretending it worked.
