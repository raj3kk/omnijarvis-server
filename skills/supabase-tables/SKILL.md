---
name: supabase-tables
description: Create tables in the user's own Supabase project from a description. Use when the user asks Jarvis to make database tables in Supabase.
allowed-tools: SUPABASE_TABLES
gate: approval
origin: catalog
category: productivity
tier: pro
---

# Supabase Tables

Use this skill when the user asks Jarvis to create tables in his own Supabase project: "Supabase me ye tables banao", "database me ek users table banao", or any table-creation request.

## Steps

1. Work out the project and the tables: each table's name, its columns with types, and which column is the key. If any of this is missing, ask once instead of guessing.
2. Show the full table plan to the user first: project, table names, and columns. Get approval on the plan before creating anything.
3. Create the tables through the hub Supabase route and report the result for each table: created, already existed, or failed with the exact error.
4. Verify by listing the tables that now exist in the project and report the list.
5. If creation fails, stop and report the exact error. Never retry with a changed schema unless the user approves the change.

## Limits

- The user's own Supabase project only. Never touch a project the user did not name, and never create tables in a shared or customer project without explicit approval naming it.
- Table creation is a sensitive, hard-gated action. It always needs approval, and it always re-asks on a retry.
- This skill creates tables only. It never reads, writes, or deletes the user's data inside those tables, and it never changes row-level security or keys.
- Supabase credentials stay on the hub. No key is ever shown on the phone.
