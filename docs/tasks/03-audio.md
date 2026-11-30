# 03 — `tts`, `verify_audio`, review at the cap

## Goal
The exact line is voiced by TTS and checked word for word by STT. A mismatch makes a new take; at the cap the run suspends for `pnpm review`, or fails with the diff in `--no-review` mode.

## Context
- [architecture.md](../architecture.md): "`tts`", "`verify_audio`", "`review`".
- [ADR 0007](../adr/0007-voiceover-separate-tts.md), [ADR 0008](../adr/0008-tts-minimax-speech-02-hd.md), [ADR 0009](../adr/0009-human-review-after-verify-cap.md), [ADR 0010](../adr/0010-stt-elevenlabs-scribe.md).

## Constraints
- The STT request never contains the line: no prompt, context or keyterms. Language set, audio-event tags off.
- One input mapper per model, and one output mapper per STT model.
- A take approved by a human is labelled "human-verified", never "STT-verified".
- Every verdict is a `verify_decisions` row.
- A take over 30 s fails the run before any video.

## Steps
1. TTS specs: MiniMax Speech-02 HD, Eleven Multilingual v2; STT specs: Scribe v2, Whisper large-v3. Each with its fal OpenAPI schema saved in `openapi/` and a mock.
2. `src/text/normalise.ts` and `src/text/diff.ts`.
3. Nested workflows: `round = dountil(take: tts → verify_audio) → review`, `voiceover = dountil(round, decision ≠ regenerate)`; `voiceover_result` gate.
4. `pnpm acceptance:stt`: TTS of altered lines (a word dropped or swapped) must fail the check on Scribe and Whisper; correct takes with numbers, names and odd punctuation must pass.

## Acceptance checks
```
pnpm test src/text test/providers.test.ts test/pipeline.test.ts
pnpm acceptance:stt          # paid, about $0.05; writes evals/stt-acceptance.md
```
Tests: a mismatch makes a new take; a match passes; the diff is recorded; the cap suspends, and fails with `--no-review`; approve resumes as human-verified; regenerate runs another round; the STT request never contains the line; normaliser cases for digits against words, casing, punctuation and names.

## Out of scope
A review UI. Multiple voices.
