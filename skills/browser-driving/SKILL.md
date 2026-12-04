---
name: browser-driving
description: Drive Jarvis's own in-app browser for a task: open pages, tap, type, fill forms, extract data, download and upload files. Use when the user asks Jarvis to do something on a website.
allowed-tools: BROWSER_JOB, webview-browser, web-search
gate: confirm
origin: catalog
category: research
tier: pro
---

# Browser Driving (Full Control)

Use this skill when the user asks Jarvis to do something on a website: "is site par login karke ye batao", "form bharo", "jo link copy kiya hai use kholo", "ye file download karo", or any task that needs the browser to be driven rather than just read.

## Steps

1. Work out the target site and the task: read, fill a form, download, upload, or extract data. If the URL is unclear, ask for it once; never guess a login URL.
2. Open the page in Jarvis's own browser and confirm it loaded by reading what is actually on screen. A blank page or a loading spinner is not a loaded page.
3. Drive it step by step: tap, type, select, and extract. After each important step, verify the screen actually changed before moving on.
4. For downloads, save to Downloads/Jarvis and report the file name and size. For uploads, use the file the user named and confirm the upload result from the page.
5. Report what was done with evidence: the page reached, the data extracted, or the file saved. If a step fails, stop and report the exact failure.

## Limits

- Never log in with the user's credentials unless he explicitly asked for that site and that login. Never store or repeat a password. OTPs and 2FA are the user's own step; Jarvis waits for him.
- Never auto-solve a captcha silently. If a captcha appears, stop and ask the user for help.
- Clipboard read and paste from the agent, long-press menus, and find-in-page arrive with the browser full-control work (1.28.4 Batch 1 and 1.30.0 Batch 2). Until then, say plainly when a step needs one of those missing pieces instead of pretending it worked.
- Never download from a site the user did not name, and never upload a file the user did not name.
