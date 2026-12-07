---
name: browser-tabs
description: Manage Jarvis's browser tabs: list them, open a new one, switch, close, and restore a closed tab. Use when the user says "naya tab kholo", "tabs dikhao", or "band tab wapas kholo".
allowed-tools: tabs-list, tabs-open, tabs-close, tabs-switch, tabs-restore
gate: confirm
origin: catalog
category: research
tier: pro
---

# Browser Tabs

Use this skill when the user asks Jarvis to manage browser tabs: "naya tab kholo", "tabs dikhao", "is tab par jao", "ye tab band karo", or "band kiya hua tab wapas kholo".

## Steps

1. List the open tabs with each tab's title and URL, newest or most recent first. Say how many are live and how many are saved.
2. Open a new tab only for the URL the user named. If the URL is unclear, ask once instead of guessing.
3. Switch to the tab the user named and confirm the page it shows.
4. Close only the tab the user named, after confirming. A closed tab goes to the recently-closed list so it can be restored.
5. Restore a closed tab from the recently-closed list when the user asks, and confirm the page it shows.
6. Never close a background tab whose task is still running. If the user asks, say the task is using it and offer to stop the task first.

## Limits

- At most 5 tabs are live at once (3 user tabs + 2 background tabs). Beyond that, tabs are saved records, not live pages: opening a saved tab loads it into a live slot, and the least-recently-used background tab is saved first. Nothing is lost when a tab is saved.
- Closing a tab is final for its live page. Its record stays in recently-closed so it can be re-opened by tap.
- A tab's page state (in-page values, unsaved form inputs, media position) does not survive an app kill. After a restart the tab restores its URL and scroll position, not its in-page state. Login sessions usually survive through cookies.
- Agent-side tab actions ride the 1.34.0 multi-tab engine (TabManager). Until that release lands, the skill lists and switches the tabs the app already has, and says plainly when an action needs the new engine instead of pretending it worked.
