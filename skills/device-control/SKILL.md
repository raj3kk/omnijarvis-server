---
name: device-control
description: Control the phone — WiFi, Bluetooth, brightness, Do Not Disturb, volume, open apps and take screenshots. Use when the user asks the phone to change or open something.
allowed-tools: shell-setting, shell-app, shell-screenshot
gate: confirm
origin: catalog
category: device
tier: pro
---

Phone control: WiFi, Bluetooth, brightness, Do Not Disturb, volume, open an app, take a screenshot — the tools Jarvis already has, packaged as a named skill with a playbook for when to use them.

Status: the catalog seed lands first (migration 0019); the tools this skill calls arrive with the 1.30.0 generic-agent core (one-tool-table fix). Installing now records the skill; execution follows the app release.

When to use: the user asks the phone to change a setting, open an app, or take a screenshot.

Steps:
1. Read the request literally. A setting change needs the setting and the value; opening an app needs the app name.
2. Confirm the change with the user first, then apply it.
3. Read the setting back and confirm what changed. A screenshot is shown to the user, never assumed correct.
4. Report the result in one line: what changed, to what value.

Limits: visible and reversible changes only. No factory reset, no uninstall without the user's explicit yes, no system setting that needs root. Some Vivo switches need a user tap — the skill says so plainly instead of pretending it changed them. Shizuku and Accessibility are already set up; without them the skill refuses plainly.
