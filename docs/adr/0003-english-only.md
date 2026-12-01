# 0003 — English-only lines
Status: Accepted
Date: 2026-11-28
## Context
The verbatim check runs STT on the spoken audio and compares the normalised transcript with the line. Each language needs its own TTS voice, STT setting and normalisation rules. The task does not require more than one language.
## Decision
The PoC supports English lines only.
## Alternatives
- Multilingual lines: rejected for the PoC. Each line would need a language picked, a TTS voice and STT language to match, and a normaliser per language.
## Consequences
- Easier: one TTS voice, one STT setting and one normaliser to build and test.
- Harder: a line in another language is not supported, and it may fail the verbatim check.
- Full Version: multilingual TTS and STT, with a voice and an STT language for each line and normalisation per language. See [cut corners](../cut-corners.md).
