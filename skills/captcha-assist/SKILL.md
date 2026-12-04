---
name: captcha-assist
description: Help the user past a captcha: detect it, explain it, and solve simple ones or wait for his help. Use when a captcha blocks a browser task.
allowed-tools: captcha-solve, webview-browser
gate: confirm
origin: catalog
category: research
tier: pro
---

# Captcha Assist

Use this skill when a captcha blocks a browser task and the user asks for help with it: "captcha aa gaya", "ye captcha solve karo", or when the browser job itself reports a captcha.

## Steps

1. Detect the captcha and name its kind (checkbox, image grid, text, or other) and the page it appeared on.
2. Tell the user what it is and what help is needed. Never try to solve it silently.
3. For a simple checkbox or text captcha the hub solver supports, attempt it once through the hub solver and report the result honestly.
4. For a grid or image captcha, show it to the user and wait for him to solve it. His tap is the answer; never guess the grid.
5. After the captcha is cleared, resume the browser task from where it stopped and report the outcome.

## Limits

- Never auto-solve a captcha without telling the user, and never solve one for a site the user did not ask Jarvis to use.
- Grid and image captchas are human work. This skill asks the user; it does not guess.
- If the solver fails, stop and report the failure. Never retry in a loop that could look like abuse, and never use a third-party captcha farm.
- Solving a captcha does not grant permission for anything else on that site. The original task's own approval still applies.
