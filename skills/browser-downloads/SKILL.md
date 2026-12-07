---
name: browser-downloads
description: List the files Jarvis downloaded, check their progress, and open one. Use when the user asks "downloads dikhao" or wants a downloaded file opened.
allowed-tools: downloads-list, downloads-open
gate: none
origin: catalog
category: research
tier: pro
---

# Browser Downloads

Use this skill when the user asks about files Jarvis downloaded: "downloads dikhao", "jo video download ki thi use kholo", "download kitna hua?", or wants a downloaded file opened or removed.

## Steps

1. List Jarvis's downloads (Downloads/Jarvis) newest-first, with each file's name, size, and status (done, in progress, or failed).
2. For a download in progress, report its progress and say it is still running instead of claiming it is done.
3. Open the file the user names, in the app that handles its type, and confirm it opened.
4. Delete a download only after the user confirms it by name. A deleted download is gone; say so before confirming.
5. If a download failed, report the exact failure and the site it came from instead of listing it as done.

## Limits

- Only Jarvis's own downloads are listed (the app's DownloadManager entries). Files the user downloaded in another app are not listed.
- Upload progress is not available for a page's own form submit: the WebView exposes no upload-progress callback. This skill reports downloads only.
- A download is started by the browser-driving skill from a site the user named. This skill never starts a download by itself and never downloads from a site the user did not name.
- Downloads list and progress arrive with the browser full-control work. Until that lands, the skill says plainly when a step needs the missing piece instead of pretending it worked.
