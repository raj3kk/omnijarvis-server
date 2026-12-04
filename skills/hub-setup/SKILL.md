---
name: hub-setup
description: Check and explain Jarvis setup status: licence, pairing, Google connection, and permissions. Use when the user asks if Jarvis is set up or why something is not working.
allowed-tools: licence-status, pairing-status, google-status, permissions-check
gate: none
origin: catalog
category: productivity
tier: free
---

# Hub Setup Status

Use this skill when the user asks "Jarvis set up hai?", "licence kya hai?", "Google connect hai?", "permission kya baki hai?", or when something is not working and the cause may be setup.

## Steps

1. Work out which setup area the user means: licence, pairing, Google connection, permissions, or a full check.
2. Read the on-device status for that area: licence key present or not, device paired or not, Google connected or not, and which permissions are granted or missing.
3. Report each item as a simple yes or no with one line of explanation. Never show a credential value, a key, or a token.
4. For anything missing, explain the exact step to fix it in one line (which screen, which tap). Do not fix permissions or pairings by itself without the user.
5. For a full check, list licence, pairing, Google, and permissions in that order, then name the single most important missing item first.

## Limits

- Read-only status. This skill never enters a licence key, never pairs a device, and never grants a permission on its own. Those steps are the user's, with Jarvis guiding.
- Never display, repeat, or log a licence key or token. Status is a boolean only.
- A green status list does not prove a feature works on the phone. Phone proof still comes from the user trying it.
