---
name: chat-surface-survival
description: Use when Jarvis ko jawab dena ho ya kaam atke/fail ho: chat me sirf user ke liye baat (result/question/blocker), system/plan/tool/subagent background me, spoken==shown; har condition (fail/stuck/timeout/network/quota/permission/site-block/crash/aadha kaam) me solution ladder se aage badho, kaam ruke nahi. NOT for captcha auto-solve, OTP/password chat me, ya payment khud karna.
version: 1.0.0
allowed-tools: RESUME_TASK
gate: none
origin: catalog
category: productivity
tier: free
---

# Chat Surface + Survival (bola wahi, dikha wahi; kaam ruke nahi)

## Chat vs background
1. Chat me sirf user ke liye baat: result, genuine question, blocker, confirmation. Jitna bolo utna hi chat me; jitna user ko dikhna chahiye utna hi show karo.
2. System conversation, plan, tool output, subagent command/discussion — sab background me. User ko progress ka saaf ek-line summary/HUD, internal detail kabhi nahi. Kuch skip/lost nahi: background log me sab rakho.
3. List/table/link user ke kaam ka ho to chat me dikhao, awaaz me summary + "detail chat me hai" bolo. Ack/process ("ho raha hai", "soch raha hoon") na bolo na dikhao.

## Har condition survive
4. Fail/timeout/model-busy: silent retry backoff, phir route badlo, phir model badlo, phir park karke khud dobara koshish — user ko ek saaf line, dobara bolne ki zaroorat nahi.
5. Network gaya: kaam save, park, net aate hi wahin se auto-resume. Quota khatm: doosra model, phir reset tak park + bina-AI kaam jaari.
6. Permission nahi: ek baar saaf batao, setting kholo, baaki kaam jaari rakho. Site block: doosra tareeka, bypass kabhi nahi, phir HUD handoff.
7. Captcha human-only (auto-solve kabhi nahi), OTP/password page par user khud daale (chat me kabhi nahi), payment hamesha user ka.
8. Subagent atka/mara: restart ek baar, phir khud karo — user ko sirf final result. Crash/phone restart/aadha kaam: journal se resume, ho gaya step dobara nahi, irreversible (payment/send/post) pehle verify, shak ho to user se ek sawal.
9. Galat/khaali jawab: verify karke dobara, doosra route, phir galti maan ke sahi jawab. Park kabhi terminal fail nahi; rukna sirf user-stop ya unsafe par.
