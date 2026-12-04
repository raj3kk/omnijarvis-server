---
name: health-connect
description: Read on-device Health Connect data: sleep, steps, workouts, and weekly summaries. Use when the user asks about his sleep, steps, or exercise.
allowed-tools: health-read
gate: none
origin: catalog
category: productivity
tier: free
---

# Health (Health Connect)

Use this skill when the user asks "meri neend kaisi rahi?", "aaj kitne steps?", "is hafte workout kaisa raha?", or wants any health summary from his phone.

## Steps

1. Work out the metric (sleep, steps, workout, heart rate if available) and the period (today, yesterday, this week).
2. Read the data from Health Connect on the device. If the permission has not been granted yet, ask the user to grant it once and stop; do not guess numbers.
3. Report the exact numbers with the period, for example "kal raat 6 ghante 20 minute neend, 11:40 pm se 6:00 am".
4. For a weekly summary, list each day briefly and note the best and worst day, then stop. Keep it short.
5. Never give a medical diagnosis or treatment advice. If the user asks for medical advice, give the numbers and suggest he ask a doctor.

## Limits

- Read-only and on-device. Health data never leaves the phone, is never uploaded to the hub, and is never shared with anyone.
- Only data Health Connect actually has can be reported. If an app has not written steps or sleep data, say "data nahi mila" instead of inventing it.
- This skill is not a doctor. It reports numbers only.
