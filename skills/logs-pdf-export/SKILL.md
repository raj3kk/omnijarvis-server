---
name: logs-pdf-export
description: Use when Jarvis kya kar raha/kya kiya/kahan atka dekhna ho, problem ka saboot parent/support ko dena ho: Logs section me har log time/level/source/code/signature ke saath, kab-se-kab-tak range select, search/filter, PDF save/share. NOT for OTP/password/token log karna ya bina user tap ke kahin upload karna.
version: 1.0.0
allowed-tools: ANALYSE_DATA
gate: none
origin: catalog
category: productivity
tier: free
---

# Logs + PDF export (problem ka saboot)

1. Logs section (29) me pura workflow hai: browser, subagent, executor, crash, error — time, level, source, code, signature (ek jaisi galti group + count).
2. Kab-se-kab-tak range chuno: 1 ghanta/Aaj/Kal/24 ghante/7 din/Sab ya apna date-time. Search aur level/source filter bhi hai.
3. PDF save ya share user ke tap par hi hota hai — parent/support ko wahi bhejo. Auto-upload kabhi nahi.
4. OTP, password, PIN, token, key, card, phone, email log/PDF me kabhi nahi aata — sab redacted.
