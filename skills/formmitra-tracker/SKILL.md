---
name: formmitra-tracker
description: Check FormMitra job listings, scholarships, and exam alerts on demand. Use when the user asks about new jobs, a scholarship last date, or an exam alert.
allowed-tools: web-search, formmitra-digest
gate: none
origin: catalog
category: productivity
tier: free
---

# FormMitra Job / Scholarship Tracker

Use this skill when the user asks "koi nayi naukri aayi?", "scholarship ki last date kab hai?", "exam ka alert hai?", or wants the FormMitra job digest on demand instead of waiting for the scheduled digest.

## Steps

1. Work out what the user wants: jobs, a scholarship, or an exam alert. If it is a specific exam or scheme, use its exact name.
2. Read the latest FormMitra digest data through the hub, then verify each listing against its source page before reporting it.
3. For every listing report the post name, department, last date, fee, and the source link. Never report a listing without its last date.
4. Check the internal dates on the source (notification date, start date, last date), not just the date an aggregator republished it. A listing republished with a fresh post date but an old last date is stale: exclude it and say why.
5. If nothing new exists, say so plainly instead of repeating old listings.

## Limits

- Read-only. This skill never applies for a job, never pays a fee, and never fills a form for the user. Fees and form submission are always the user's own action.
- Some portals need the user's own login and OTP (for example NSP OTR). Never ask for or use the user's OTP; tell the user the step needs him.
- Never invent a last date, a fee, or eligibility. If the source does not state it, say "source par nahi likha".
