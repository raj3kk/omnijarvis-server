---
name: documents
description: Use when the user asks "document banao", "letter likho", wants a report/note or fields extracted. NOT for photo editing.
version: 1.0.2
trigger: document
allowed-tools: docs-ingest, docs-extract, docs-certificate
gate: confirm
origin: catalog
category: productivity
tier: pro
---
Documents through the hub docs routes: /api/docs/ingest to store text, /api/docs/extract for structured fields, /api/docs/certificate for a shareable certificate link.

When to use: writing a report or note, pulling fields out of a document, making a document shareable.

Steps:
1. Ask what the document is for and who will read it before writing. Keep the user's words where they gave them.
2. Draft in full, then show the draft. Edit only after the user approves the shape.
3. Extraction returns the fields the user asked for with the source page or line for each one. A field that is not in the document is reported as missing, never guessed.
4. A certificate link is created only when the user asks to share. Say who can open it before creating it.

Limits: text documents only in v1. Spreadsheets and slides are out of scope and must be refused plainly.
