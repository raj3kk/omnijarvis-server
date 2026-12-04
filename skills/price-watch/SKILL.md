---
name: price-watch
description: Watch a product's price and alert the user when it drops below a target. Use when the user wants a price-drop alert, a wishlist tracked, or products compared.
allowed-tools: webview-browser, web-search, price-watch-list
gate: confirm
origin: catalog
category: commerce
tier: pro
---

# Shopping + Price Watch

Use this skill when the user says "is phone ka daam 20,000 se neeche aaye to batao", wants a product watched, or wants products compared across Flipkart, Amazon, or other stores. It extends the one-off live page check into a standing watch.

## Steps

1. Identify the product (exact name or link) and, for a watch, the target price. If either is missing, ask once instead of guessing.
2. For a comparison, check the live price on each store named by the user and report each price with its store and link. Never report a price you did not just read from the page.
3. For a watch, confirm the product, the target price, and the store with the user first, then save the watch. Report the current price at the time the watch is set.
4. When a watched price drops to or below the target, alert the user with the new price, the store, and the link. Check the page again before alerting so a stale or wrong price is never announced.
5. List or remove watches only when the user asks. A removed watch never alerts again.

## Limits

- Search and watch only. This skill never buys anything, never adds to a cart, and never pays. Any purchase is the user's own action in his own app.
- Prices change fast and pages differ by seller and location. Always name the store and the time of the check with every price.
- A watch checks on a schedule while the phone is alive; it does not guarantee an instant alert the second a price changes.
