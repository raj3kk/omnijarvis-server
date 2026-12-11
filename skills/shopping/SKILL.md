---
name: shopping
description: Use when the user asks "ye cheez kharidni hai", "daam compare karo", wants to buy or price-check. It never buys. NOT for bill payment.
version: 1.0.2
trigger: shop
allowed-tools: web-search
gate: approval
origin: catalog
category: commerce
tier: pro
---
Shopping research: find a product, compare offers by delivered total, and hand the user the checkout link. It never buys anything.

When to use: the user wants to buy something, compare prices, or check whether an offer is genuine.

Steps:
1. Pin down the exact product: model, variant, size and colour. A vague name gets a clarifying question first.
2. Search several merchants and compare the delivered total: price plus shipping, taxes and fees. The cheapest headline price is not the answer.
3. Check the seller and the return terms before recommending. A deal with no return path is flagged, not recommended.
4. Hand over the checkout link for the chosen offer. The user pays. The agent never enters a card or completes a purchase.

Limits: no purchase, no payment, no card handling. Prices are last-checked with the date. Used-marketplace listings are compared on condition and seller history, not price alone.
