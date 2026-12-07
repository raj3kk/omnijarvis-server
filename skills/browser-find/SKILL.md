---
name: browser-find
description: Find text inside the page Jarvis has open: search, count matches, and jump to the next one. Use when the user says "is page par X dhoondo".
allowed-tools: find-in-page
gate: none
origin: catalog
category: research
tier: pro
---

# Find in Page

Use this skill when the user asks Jarvis to find something on the page that is already open: "is page par price dhoondo", "ye word kitni baar aaya?", or "agle match par jao".

## Steps

1. Work out the exact search text from the user's words. If it is unclear, ask once instead of guessing.
2. Search the current page and report how many matches there are. If there are none, say so plainly and stop.
3. Jump to the first match and show the text around it so the user can see the context.
4. Move to the next or previous match when the user asks, and report which match number it is out of the total.
5. If the page loads more content as it scrolls, scroll first and search again, and say that the count changed.

## Limits

- Find searches the page Jarvis has open (the active tab, or the background tab of the running job). It searches the loaded page text, not the whole website and not other tabs.
- A page that lazy-loads content may need a scroll before all matches appear. The count is for what has loaded so far, and the skill says so.
- Find never changes the page. It only moves the view to a match.
- Find-in-page arrives with the browser full-control work. Until that lands, the skill says plainly when a step needs the missing piece instead of pretending it worked.
