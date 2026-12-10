---
name: contacts-relationships
description: Contacts — naam se number, aane wale birthdays, per-contact notes. Use when the user asks "Raj ka number do" or "agle mahine kiske birthday hain".
allowed-tools: CONTACTS
gate: none
origin: catalog
category: communication
tier: free
---

# Contacts Relationships

Use this skill when the user asks about his people: "Raj ka number do", "agle mahine kiske birthday hain", "Raj ka birthday kab hai", "Raj ke liye note: FormMitra, SCI window closed", or "Raj ka note dikhao".

## Steps

1. Work out what the user wants: a number lookup, upcoming birthdays (default: next 30 days, or a week, or today), one person's birthday, or a per-contact note (save / read).
2. For a lookup, read the number from the device contacts and report it. A lookup never dials — calling is the separate Calls action, with confirmation.
3. For birthdays, read the birthday events saved on the contacts. Report who has a birthday and when ("aaj", "kal", "11 din me"). When no contact has a birthday saved, say so plainly — never invent a date.
4. For a note, save it as a local note on the phone ("NOTE:<name>:<text>") or read back the saved note for that person. A note never leaves the phone.
5. If Contacts permission is missing, say so and point to Settings — never guess a number or a date from memory.

## Limits

- Read-only, except the local note store. No message, no call, no edit to any contact is ever made by this skill.
- "Call X on his birthday" is not an auto-dial: a birthday is a reminder the user acts on; dialling without confirmation is never done. A routine can carry it with its run-time confirmation.
- A contact the phone does not have is "nahi mila" — never a guessed number.
- Contacts rides the 1.48.0 executor (CONTACTS action). Until that release lands, the skill says plainly when an action needs the new executor instead of pretending it worked.
