---
name: transcription
description: Use when user asks "is recording ko likh do", audio/video to text. NOT for translation.
version: 1.0.2
trigger: transcribe
allowed-tools: speech-to-text
gate: none
origin: catalog
category: productivity
tier: pro
---
Transcription of audio the user provides, using the phone's on-device speech recognition, returned as text with speaker labels and a short summary.

When to use: the user shares a recording or voice note and wants the words as text.

Steps:
1. Take the audio the user provided. No audio, no transcript.
2. Transcribe in bounded chunks and keep going where the last chunk ended. A chunk that fails is retried once, then reported as untranscribed.
3. Mark uncertain words as uncertain. Mark speaker changes where they are clear. Never smooth a sentence into words the speaker did not say.
4. Return the full text plus a short summary: the points made and any numbers, dates or names spoken.

Limits: on-device speech recognition only in v1. A language the recognizer does not support is refused plainly. No transcript is ever invented for silent or unclear audio.
