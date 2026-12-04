---
name: whopclip-helper
description: Drive the WhopClip clipping pipeline from Jarvis: campaigns, submissions, rewards, and daily status. Use when the user asks about clipping, a campaign, or a submission.
allowed-tools: whopclip-campaigns, whopclip-submissions, webview-browser
gate: approval
origin: catalog
category: commerce
tier: pro
---

# WhopClip Clip Helper

Use this skill when the user asks "clip banao", "campaign join karo", "aaj ki clipping status batao", or about a WhopClip campaign, submission, or reward.

## Steps

1. Work out the request: campaign list, join a campaign, submission status, or rewards.
2. For status questions, fetch the live WhopClip data through the hub and report campaigns joined, clips submitted today, and rewards earned, with exact numbers.
3. For joining a campaign, show the campaign name, reward, and rules to the user first, then join only after the approval card.
4. For a submission, prepare the clip details, show them to the user, and submit only after approval. Keep the autopilot cap in mind: at most 4 submissions a day, spaced out.
5. Never claim a submission succeeded until the WhopClip side confirms it. Report the confirmation or the error exactly as returned.

## Limits

- Never submit a clip without the user's approval, and never bypass the daily submission cap. The cap is enforced server-side and this skill must not try to work around it.
- Never join a campaign the user did not name, and never spend money on a campaign.
- Clipping quality rules still apply: the clip itself is produced by the clipping pipeline, not invented by this skill. If no clip exists for a campaign, say so instead of submitting an empty or wrong clip.
