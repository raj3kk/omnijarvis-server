---
name: smart-home
description: Switch Home Assistant devices on/off or set them (lights, fans, climate, locks) once Home Assistant is connected. Use when the user says "living room ki light on karo". Dormant until connected — it never invents a device.
allowed-tools: home-assistant-states, home-assistant-service
gate: approval
origin: catalog
category: device
tier: pro
---

# Smart Home

Use this skill when the user asks Jarvis to switch something on or off at home: "living room ki light on karo", "fan band karo", "AC 24 par set karo".

## Steps

1. Work out the device and the action from the user's words. If either is unclear, ask once instead of guessing a device.
2. If Home Assistant is not connected, say so honestly and say how to connect it (Settings → Home Assistant URL + long-lived token). Never invent a device or a state.
3. Read the device list from Home Assistant and match the device the user named (exact id, then exact name, then a unique partial match). If two devices match, ask which one instead of picking.
4. Confirm the action with the user (device + action named) before running it — a physical change always asks first.
5. Run the action and report the result from Home Assistant. If it fails, say so plainly with the reason.

## Limits

- Dormant until connected: without Home Assistant, this skill does nothing except say how to connect it. Google Home is browser-only (home.google.com); there is no Home API path in v1.
- A lock is a physical change like any other: it asks at run time (device + action named) before running, whether the command came from the user directly or from a routine firing. A routine can never lock the user out unattended.
- The Home Assistant token is stored encrypted on the phone only. It is never read back, repeated, or sent anywhere except to the user's own Home Assistant server.
