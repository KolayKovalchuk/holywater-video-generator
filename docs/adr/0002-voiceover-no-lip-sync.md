# 0002 — Voiceover narrator, no on-screen speaker
Status: Superseded by [0007](0007-voiceover-separate-tts.md)
Date: 2026-11-28
## Context
The output is one 8–30 s video of 1–2 shots, with the line spoken word for word. The line can be spoken by an on-screen character or by an off-screen narrator. The budget is $20–30 for development and 19 hours.
## Decision
The line is a voiceover from an off-screen narrator. There is no lip sync.
## Alternatives
- An on-screen character with a lip-sync stage: rejected for the PoC. It adds a model, a stage and a failure mode, with its own QC (sync offset, face present).
## Consequences
- Easier: the video and the audio are made separately and muxed, so the shots need no faces or timing.
- Easier: the QC covers only the audio's verbatim check.
- Harder: the result is less engaging than a character speaking on screen.
- Full Version: an on-screen character, with a lip-sync stage and its own QC. See [cut corners](../cut-corners.md).
