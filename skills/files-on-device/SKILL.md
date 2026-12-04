---
name: files-on-device
description: Browse, read, write, copy, move, search, and manage files and APKs on the phone. Use when the user asks about a file, wants a file found, edited, or an APK installed.
allowed-tools: files-list, files-read, files-write, files-search, apk-install
gate: confirm
origin: catalog
category: device
tier: pro
---

# Files On Device

Use this skill when the user asks about files on his phone: "ye file kahan hai?", "is file ko padho", "is text ko file me likho", "photo dhoondo", "APK install karo", or any file or folder task in the Files tab.

## Steps

1. Work out the file or folder and the action: list, read, write, copy, move, delete, search, share, or install an APK. If the path is unclear, ask once or search by name instead of guessing.
2. For a read or search, show the path and the content found. For a search, report every match with its path; never report a file that does not exist.
3. For a write, show the exact content first and confirm the target path, then write and verify by reading it back.
4. For a copy or move, confirm the destination, run it, and verify the file is at the new location.
5. For a delete, always confirm with the user first, naming the exact file. For an APK install, confirm the APK path first, then install and report the installed app name and version.

## Limits

- Only the user's own storage. System paths and other apps' private data are blocked, and the skill never works around that.
- Deletes are destructive. Until the 24-hour undo window (trash hold) exists as a platform safety net, a confirmed delete is final: say that before confirming.
- Never install an APK the user did not name, and never install from an unknown source without the user saying so.
- Never read or share files containing the user's credentials, keys, or private documents with anyone except the user.
