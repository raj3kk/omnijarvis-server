---
name: calls
description: Answer and talk on phone calls, dial numbers, open WhatsApp calls, and read the call log. Use when the user asks Jarvis to handle a call or dial someone.
allowed-tools: call-answer, call-dial, call-log, whatsapp-call-intent
gate: approval
origin: catalog
category: communication
tier: pro
---

# Calls Skill (Answer + Talk)

Use this skill when the user asks Jarvis to answer a call, talk to a caller, dial a number, start a WhatsApp call, or read the call log. This is the voice flow on top of the call-audio engine.

## Steps

1. For an incoming call, announce it first: who is calling and from which number. Never answer without the user's approval or a rule he has set.
2. After approval, answer on speakerphone, greet the caller, and transcribe what the caller says. Reply in the user's voice style, short and plain.
3. Take a message if the caller wants to leave one: note the name, the message, and the time, then report it to the user when the call ends.
4. For dialling, confirm the number and the name with the user first, then dial. For a WhatsApp call, open it through the WhatsApp app and say clearly that it is a speakerphone call.
5. For the call log, read the on-device log and report recent calls with number, direction, time, and duration. End every call cleanly and report the call summary.

## Limits

- This skill depends on the call-audio engine, which is gated on the M0 phone probe (P2 and P3 results from the user). If the engine is not proven on this phone, the skill cannot talk on a call: it can only announce the call, dial, and take the caller's number. Say that honestly instead of pretending the audio path works.
- Never auto-answer a call without the user's rule. Never record a call without telling the caller.
- The speakerphone path is acoustic, so audio quality is degraded. Never promise a clean two-way call until the M0 probe proves it.
- No SIP gateway and no third-party calling service. Calls go through the phone's own dialer and WhatsApp only.
