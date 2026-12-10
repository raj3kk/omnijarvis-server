---
name: data-analysis
description: Analyse a CSV/spreadsheet on the phone — totals, averages, trend, top rows. Use when the user asks "sales.csv analyse karo" or "is sheet ka total kitna hai".
allowed-tools: ANALYSE_DATA
gate: none
origin: catalog
category: productivity
tier: free
---

# Data Analysis

Use this skill when the user asks about a spreadsheet or CSV file on the phone: "sales.csv analyse karo", "is sheet ka total kitna hai", "amount ka trend kya hai", or "sabse bada expense kaun sa hai".

## Steps

1. Work out which file the user means: a full path (e.g. "/sdcard/Download/sales.csv") or a filename (searched in Download + Documents). If neither is named, ask once instead of guessing.
2. Read the file on the device (same Shizuku file path as Files on Device) and analyse it deterministically: row count, each numeric column's total / average / min / max, the trend of the leading column (first half vs second half), and the top rows by that column.
3. If the user's question names a column, lead with that column's numbers. Report in Hinglish, with the file name and how many rows were seen — a file bigger than the 256 KB read cap is reported as partial, never as whole.
4. If the file is not a CSV/TSV, or has no numeric column, say so plainly instead of inventing numbers.

## Limits

- No Python runs on the phone — the analysis is a deterministic on-device summary, not code execution. Every number comes from the parsed cells.
- Charts as images are not supported in this release — the answer is text. If the user asks for a chart, say so plainly.
- Only CSV/TSV/text files. A file the user cannot read with Files on Device cannot be analysed either.
- Data analysis rides the 1.48.0 executor (ANALYSE_DATA action). Until that release lands, the skill says plainly when an action needs the new executor instead of pretending it worked.
