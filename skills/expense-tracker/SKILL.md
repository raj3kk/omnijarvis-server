---
name: expense-tracker
description: Kharcha hisaab — bank SMS + manual log se monthly totals and category split. Use when the user asks "is mahine kitna kharcha hua" or "Rs 500 sabzi note kar lo".
allowed-tools: EXPENSE_TRACKER
gate: none
origin: catalog
category: productivity
tier: free
---

# Expense Tracker

Use this skill when the user asks about his spending: "is mahine kitna kharcha hua", "aaj kitna kharcha hua", "category-wise batao", "kis cheez par sabse zyada kharcha hua", or "Rs 500 sabzi note kar lo".

## Steps

1. Work out what the user wants: a total for a period (today / this week / this month — default this month), a category split, or a manual log entry (an amount + words, e.g. "Rs 500 sabzi note kar lo").
2. For a total or a split, read the bank SMS debits on the device (same parser as UPI Helper — credit messages are never counted) and merge them with the manual voice log for the same period. Categorise each debit from its SMS text (food, groceries, shopping, travel, bills, health, entertainment, other).
3. Report in Hinglish: the total first, then the number of entries and the biggest spend, then the top categories (for a category question, the full split). When nothing is found — no SMS and no manual entries — say so plainly instead of inventing a total.
4. For a manual log, save the amount + category + note as a local note on the phone and confirm it with the month's manual total. A log entry is only a note — it never touches a bank or a UPI app.
5. If SMS permission is missing, ask for it once (the UPI Helper path) and stop — never guess from memory.

## Limits

- Read-only insights: Jarvis never moves money, never pays, never enters a PIN. A payment request is a UPI Helper job, not this skill.
- Never invent a total, a category, or a merchant. A number comes from an SMS or a logged entry, or it is not stated.
- SMS bodies are never logged, never leave the phone — only totals and counts are spoken.
- Expense tracking rides the 1.48.0 executor (EXPENSE_TRACKER action). Until that release lands, the skill says plainly when an action needs the new executor instead of pretending it worked.
