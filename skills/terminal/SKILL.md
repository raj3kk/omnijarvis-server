---
name: terminal
description: Run shell commands in the in-app terminal and report the output. Use when the user asks Jarvis to run a command or check something from the terminal.
allowed-tools: terminal-shell
gate: confirm
origin: catalog
category: device
tier: pro
---

# Terminal

Use this skill when the user asks Jarvis to run a shell command, check output, or do terminal work in the app's Terminal tab: "ye command chalao", "output dikhao", or any shell task.

## Steps

1. Work out the exact command and what it is for. If the command is unclear, ask once instead of guessing.
2. Check the command against the terminal denylist first (destructive disk writes, raw device writes, leaving app storage, and similar blocked patterns). If it is blocked, refuse plainly with the reason and offer a safe alternative.
3. Run the command inside app storage only, capture the output, and report it exactly: stdout, errors, and the exit result. Never summarise away an error.
4. Keep the output short in chat: show the relevant lines and say how many lines there were in total.
5. If a command hangs or runs long, stop it on the user's word and report that it was stopped.

## Limits

- App storage only. The terminal cannot touch root, system paths, or raw devices, and this skill never tries to escape that sandbox.
- Blocked commands are refused, not reworded. Tricks like word-split or re-spelling to dodge the denylist are forbidden.
- Never run a command that deletes, formats, or wipes anything without the user's explicit confirmation naming the target.
- Never run a command that sends the user's data anywhere (upload, exfiltration) unless the user explicitly asked for that exact destination.
