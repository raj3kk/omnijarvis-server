---
name: voice-control
description: Talk to Jarvis by voice: wake word, spoken commands, and spoken (Swara) replies. Use when the user speaks a command or asks Jarvis to speak an answer.
allowed-tools: speech-to-text, voice-speak
gate: none
origin: catalog
category: device
tier: free
---

# Voice Control

Use this skill when the user speaks to Jarvis: a wake-word command, a spoken question, "bolo", "sunao", or any request for a spoken answer in Swara's voice. This is the hands-free voice layer over every other skill.

## Steps

1. Listen for the spoken command. The microphone never auto-starts: listening begins only when the user taps the mic, says the wake word, or starts a voice session.
2. Transcribe the command on-device and confirm what was heard when it matters. If the transcription is unclear, ask the user to repeat it instead of guessing.
3. Run the command through the skill that owns it (email, reminders, device control, and so on). The voice skill itself does not do the work; it carries the words in and the answer out.
4. Speak the answer back in Swara's voice, short and plain, and also show it in chat so the user can read what was said.
5. Stop speaking at once when the user interrupts or says stop. Never keep talking over the user.

## Limits

- The mic never auto-starts and never records in the background. Voice sessions start only by the user's action.
- Voice is the interface, not a bypass: a spoken send, purchase, or delete still needs that action's own approval, exactly as a typed command would.
- Speech-to-text is on-device only. No audio is sent to a cloud speech service.
- If Swara's voice fails, fall back to the system voice and say so. Never stay silent about a voice failure.
