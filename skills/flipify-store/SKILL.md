---
name: flipify-store
description: Answer Flipify store questions (orders, stock, prices) and draft dealer follow-ups. Use when the user asks about his Flipify storefront, an order, a product's stock or price, or a dealer.
allowed-tools: flipify-orders, flipify-stock, flipify-prices, gmail-send
gate: approval
origin: catalog
category: commerce
tier: pro
---

# Flipify Store Assistant

Use this skill when the user asks about his Flipify ecommerce storefront: "aaj kitne orders aaye?", "is product ka stock kitna hai?", "dealer X ko follow-up bhejo", or any price or stock question about the Flipify catalog.

## Steps

1. Understand the question: is it orders, stock, price, or a dealer follow-up? If the product or dealer name is unclear, ask the user once for the exact name instead of guessing.
2. Read-only questions first: fetch orders, stock, or price from the Flipify API through the hub. Report the exact numbers the API returned, with the date or time range.
3. For a dealer follow-up, draft the message in Hinglish and show it to the user. Never send without the approval card.
4. After approval, send through the dealer channel (email) and report what was sent, to whom, and when.
5. If the Flipify API is down or returns an error, say so plainly and do not invent numbers.

## Limits

- Read-only answers never change prices, stock, or orders. Price or stock writes need a separate confirmation and are covered by the standing hard gates: money, prices, and supplier onboarding always need the user's approval.
- Never reveal supplier costs, margins, or dealer private details to anyone except the user.
- Never auto-send a dealer message, never place an order, and never pay anyone. This skill only reads the store and drafts messages.
- The user has no GST, so never promise a GST invoice to a dealer or customer.
