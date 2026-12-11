---
name: knowledge-organization
description: Use when the user asks "notes sambhalo", "jaankari jodo", wants something saved/found/filed. NOT for web search.
version: 1.0.2
trigger: organize
allowed-tools: drive-files, drive-upload
gate: confirm
origin: catalog
category: productivity
tier: pro
---
Knowledge organization: save notes and documents to Drive, find them again, and keep the structure the user already uses.

When to use: the user wants something saved for later, found again, or filed under a topic.

Steps:
1. Save with a clear title, the date and the tags the user gave. A note with no title gets one from its first line.
2. Finding starts with the user's own words. Search Drive and the saved notes before searching the web.
3. When filing, use the folders and tags that already exist. A new folder is created only when the user asks for it.
4. Report where it was saved or found, with the exact title, so the user can open it.

Limits: Drive only, the connected account only. Nothing is deleted or moved without the user naming it. Private notes are never shared.
