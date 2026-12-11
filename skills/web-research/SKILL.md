---
name: web-research
description: Use when the user asks "internet par khojo", "jaankari nikalo" or needs live information. NOT for files already on the phone.
version: 1.0.2
trigger: research
allowed-tools: web-search, webview-browser
gate: none
origin: catalog
category: research
tier: free
---
Web research using the hub LLM router (BYOK Gemini or Groq) plus the in-app WebView browser for live pages.

When to use: any question that needs current facts, comparisons, or sources from the web.

Steps:
1. Break the question into the smallest checkable claims.
2. Search each claim and open the source page. Prefer the primary source over an aggregator that republishes it.
3. Report each fact with its source and date. If two sources disagree, show both and say which one is primary.
4. A fact with no source is labelled as unverified, never stated as true.

Limits: no paywalled source is ever claimed as read. Dates on republished listings are not trusted on their own, read the internal dates on the page.
