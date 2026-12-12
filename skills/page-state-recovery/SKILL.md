---
name: page-state-recovery
description: Use when app restart/process-death ke baad wahi page/state wapas chahiye, back dabane par pichhla page, chat section/draft/browser tab/project jahan chhoda tha wahi mile: snapshot restore explicit intent se neeche, stale/invalid par home. NOT for OTP/password/PIN draft save karna ya galat page par zabardasti bhejna.
version: 1.0.0
allowed-tools: RESUME_TASK
gate: none
origin: catalog
category: productivity
tier: free
---

# Page/state recovery (wahi page, wahi haalat)

1. Har navigation par snapshot save hota hai: section, back-stack, chat section, aadha draft, chuna project/file, browser active tab/URL/scroll.
2. Restart par wahi page khulta hai. Notification/overlay ka explicit tab aur pending project preview restore se upar hain. 7 din purana ya invalid snapshot = home, galat jagah kabhi nahi.
3. Back = pichhla page, phir home, home par app band (normal).
4. OTP/password/PIN jaisa draft kabhi save nahi hota; browser URL me token/otp param save nahi hota.
