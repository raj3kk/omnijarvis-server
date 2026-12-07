---
name: browser-background
description: Run a browser job in the background: start it, check where it stands, and get the result when it finishes. Use when the user says "background me ye karo" or asks where a background job stands.
allowed-tools: BROWSER_JOB, browser-jobs-list, browser-jobs-status
gate: confirm
origin: catalog
category: research
tier: pro
---

# Background Browser Jobs

Use this skill when the user asks Jarvis to do browser work in the background: "background me is site par ye karo", "kaam khatm hote hi batao", or "background wala kaam kahan tak pahuncha?".

## Steps

1. Start the job in its own background tab. The page the user is reading never changes; background work never navigates the visible tab away.
2. Tell the user the job's place: at most 3 browser jobs run at once (2 background + 1 foreground). A 4th job queues with a named position and starts when a slot frees.
3. Report progress by task name, with the last completed step and what is happening now. Never mix two tasks' progress into one line.
4. When the job finishes, report the result with evidence: the page reached, the data extracted, or the file saved. If a step failed, report the exact failure.
5. If the job parks (a captcha, an approval, or a missing file), say exactly what it is waiting for and wait for the user. Never guess a destructive step.

## Limits

- Background tabs need the app alive. After the app is killed, a background job resumes within about 15 minutes from its last saved step, never instantly. After a Force-Stop, nothing resumes until the user opens the app.
- A background job never drives the tab the user is watching. Uploads from a background tab need a file the user already named; a headless tab cannot open a file picker.
- A captcha parks the job for human help. It never auto-solves and never retries in a loop.
- Background browser jobs ride the 1.34.0 multi-tab engine (TabManager + TaskRegistry). Until that release lands, the skill starts the job in the foreground and says so instead of pretending it ran in the background.
