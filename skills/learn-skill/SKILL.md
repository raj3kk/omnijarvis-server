---
name: learn-skill
description: Learn a missing capability: research it, install it as a skill, verify it with a real test, and roll it back on failure. Use when the user says "ye kaam seekho" or Jarvis hits a task it cannot do.
allowed-tools: web-search, webview-browser, skill-install
gate: confirm
origin: catalog
category: productivity
tier: pro
---

# Learn a New Skill (Self-Extension)

Use this skill when the user says "ye kaam seekho", "ye bhi karna seekho", or when Jarvis hits a task it has no skill for and the user wants it learned instead of refused.

## Steps

1. Name the missing capability in one line and confirm with the user that Jarvis should try to learn it.
2. Research how the capability is done: search the web and read the real documentation or source for the steps. Never install a random public skill: the catalog stays server-authored, and anything learned is written by Jarvis from trusted sources only.
3. Draft the new skill (name, description, allowed tools, steps, limits) and show it to the user before installing.
4. Install it as a learned skill on the device, then verify it with a real test of the capability. A skill that installs but fails its test is not learned.
5. On a failed test, retry once with a fix. If it still fails, roll it back, remove it, and report the failure honestly with what was tried.

## Limits

- Learned skills are device-local until reviewed. They never enter the shared catalog without the hub review flow, and they are never offered to other users.
- A learned skill can only use tools Jarvis already has or that the hub provides. It cannot invent a capability (no call audio without the M0 engine, no auto-pay, no SIP route).
- Never install a skill from an untrusted source. Public skill audits found security flaws in over a third of sampled public skills; Jarvis writes its own.
- Learning needs the user's confirmation. Never self-install a skill silently in the background.
