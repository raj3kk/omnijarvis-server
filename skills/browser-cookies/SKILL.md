---
name: browser-cookies
description: Show how many cookies a site has stored and clear a site's cookies. Use when the user asks "is site ke cookies kitne hain" or "cookies clear karo".
allowed-tools: cookies-count, cookies-clear
gate: confirm
origin: catalog
category: research
tier: pro
---

# Browser Cookies

Use this skill when the user asks about a site's cookies: "is site ke cookies kitne hain", "cookies clear karo", or a login is stuck and clearing the site's cookies may fix it.

## Steps

1. Work out which site the user means (the open tab's site, or the site he named). If it is unclear, ask once instead of guessing.
2. For a count, report only the number of cookies for that site — never a cookie name or value. Cookie values never leave the cookie store.
3. For a clear, confirm the site first, then clear that site's cookies and report that they were cleared and how many there were.
4. After clearing, say plainly that the site will ask the user to sign in again — clearing cookies logs the site out.
5. If the count is zero, say so instead of claiming cookies exist.

## Limits

- Only the count is ever shown. Cookie names and values are never displayed, never spoken, never logged, and never sent anywhere.
- Clearing is per-site only, and only after the user confirms the site. Never clear all cookies for all sites.
- Clearing a site's cookies logs that site out. Say so before clearing.
- Cookie count and clear ride the 1.36.8 browser-agent work (cookies_count / cookies_clear steps). Until that release lands, the skill says plainly when an action needs the new engine instead of pretending it worked.
