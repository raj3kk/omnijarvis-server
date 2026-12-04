---
name: coding-builder
description: Build a website or app from a spoken request: plan, build, push to GitHub, and deploy to Vercel, with evidence at each step. Use when the user says "website banao" or asks for code.
allowed-tools: BUILD, GITHUB_PUSH, VERCEL_DEPLOY, HTTP_CHECK
gate: approval
origin: catalog
category: productivity
tier: pro
---

# Coding / App-Building Skill

Use this skill when the user says "website banao", "app banao", or asks Jarvis to write code, fix code, or deploy something. It is the repeatable playbook for plan, build, push, and deploy.

## Steps

1. Understand the request and show a short plan first: what will be built, which pages or features, and where it will be deployed. Get the user's go-ahead on the plan before writing code.
2. Build with the in-app builder: write the project files, then run the preview and check it actually loads. Report the preview result honestly, including any error.
3. Push to GitHub only after the approval card. Use a clear commit message. Log-only commits must carry "[skip ci]" so they do not burn the Vercel deployment budget.
4. Deploy to Vercel only after the approval card. Then check the live routes (home page and one API route) and report the real status codes. A deployment marked READY is not proof until a live route returns 200.
5. Report evidence at each step: what was built, the commit, the deployment, and the live check. If any step fails, stop, report the exact error, and do not claim success.

## Limits

- Pushes and deploys always need approval. Never push or deploy without the approval card.
- The Vercel Hobby plan allows 100 deployments per rolling 24 hours across the account. Never burn deploys on log-only changes.
- GitHub pushes need the admin GitHub token on the hub. If the token is missing, the push step is blocked: say so and stop instead of working around it.
- Never invent a live URL or a success. A build is only done when the live check passes.
