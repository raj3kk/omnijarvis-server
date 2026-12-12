---
name: daily-money
description: Use when UPI se paisa bhejna ho, kharcha kitna hua poochha jaye, ya bill/recharge taiyaari ho: UPI link sirf user-bataye VPA+amount par (app khulta hai, PIN user ka), bank-SMS debit kharcha summary, bill/recharge payment gate park. NOT for PIN daalna, naam se UPI id guess karna, ya live bill amount andaze se batana.
version: 1.0.0
allowed-tools: COMMON_SERVICE
gate: none
origin: catalog
category: productivity
tier: free
---

# Roz ka paisa (UPI / kharcha / bill — PIN hamesha user ka)

1. UPI bhejna: link sirf user-bataye sahi UPI id + rakam par banao. Naam se UPI id guess kabhi nahi — galat id matlab paisa galat aadmi ko. Link sirf user ka UPI app kholta hai, PIN user khud daalega.
2. Fraud yaad dilao: paisa PAANE ke liye PIN kabhi nahi lagta. Collect request ya QR scan par PIN manga jaye to fraud hai.
3. Kharcha: bank SMS ke sirf debit gino, credit/refund nahi. SMS body kabhi chat/log me nahi, sirf kul rakam. Permission na ho to saaf batao, total invent nahi.
4. Bill/recharge: taiyaari + due-date reminder, payment gate par park. Live amount biller/UPI app me hi dikhega — BBPS licence nahi hai, andaze se amount kabhi nahi. Plan tulna validity-din + roz data + bundle shart ke saath.
