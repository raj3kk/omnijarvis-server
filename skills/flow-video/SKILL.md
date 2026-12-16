---
name: flow-video
description: Use when user bole "video banao", "Flow se clip banao", reel/short ke liye AI video chahiye: Google Flow/Veo se 4/6/8 second clip generate. NOT for video publish/post karna (woh social-post hai), ya bina login/credit ke vaada.
version: 1.0.0
allowed-tools: FLOW_VIDEO
gate: confirm
origin: catalog
category: creator
tier: pro
---

# Flow video (Google Flow / Veo clip)

1. User ke words se saaf prompt banao: subject, jagah, camera, mood. Duration 4, 6 ya 8 second me se user ki baat se chuno, pakka na ho to 8. FLOW_VIDEO executor chalao (videoPrompt + videoDurationSec).
2. Ye sirf generate karta hai, publish kabhi nahi. Bana clip user ko dikhao, gallery me save karo, download ka rasta do.
3. Login/credit/quota par atke to sach bolo aur HUD sign-in ka rasta do — guest par video ka vaada kabhi nahi, nakli clip kabhi nahi.
4. Ek samay ek bhaari kaam queue me; fail ho to wajah ke saath report, chup kabhi nahi.
