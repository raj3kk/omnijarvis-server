---
name: live-page-checks
description: Use when the user names a product page and asks what it costs or whether it is in stock right now.
version: 1.0.1
trigger: check page
allowed-tools: webview-browser
gate: none
origin: catalog
category: research
tier: pro
---
Live page checks: read a current product page through the WebView browser and report price, stock or availability as of now.

When to use: the user asks whether something is in stock, what it costs right now, or whether a page changed.

Steps:
1. Open the exact URL the user gave. A search result is not a page check.
2. Read the price, stock state and any delivery note directly from the page. Quote the text you read.
3. Say when you checked it. A check from an hour ago is stale and is labelled as such.
4. If the page will not load, say so plainly and stop. Never report a price from memory or from another site.

Limits: one URL per check. Login-walled pages are reported as unreadable, never bypassed. No purchase follows a check without a separate user step.
