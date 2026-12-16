---
name: social-post
description: Use when user bole "Instagram par post karo", "YouTube par daalo", "Facebook par reel lagao": taiyaar video file caption ke saath post. NOT for video banana (woh flow-video hai), ya bina user approval ke publish.
version: 1.0.0
allowed-tools: POST_SOCIAL
gate: approval
origin: catalog
category: creator
tier: pro
---

# Social post (Instagram / YouTube / Facebook)

1. Video file, platform (instagram/youtube/facebook) aur caption pakka karo — kuch missing ho to ek sawaal, guess kabhi nahi. POST_SOCIAL executor chalao (postPlatforms + postCaption + filePath).
2. Publish bahar ka kaam hai: har baar user approval pehle, jab tak us platform ke liye 'Allow all time' grant na ho. Caption exact wahi jo user ne approve kiya.
3. Login/captcha/OTP par atke to HUD me user ko do — captcha khud solve kabhi nahi, password chat me kabhi nahi.
4. Post ke baad live link ke saath report; fail ho to wajah saaf, 'ho gaya' jhooth kabhi nahi.
