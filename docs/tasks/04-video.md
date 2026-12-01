# 04 — `plan_shots`, `video`, `qc_video`

## Goal
The verified voiceover's length sets 1–2 shots; each shot is generated and probed on its own, and a failed shot regenerates alone.

## Context
- [architecture.md](../architecture.md): "`plan_shots`", "`video`", "`qc_video`".
- [ADR 0005](../adr/0005-video-provider-fal.md), [ADR 0006](../adr/0006-video-models.md), [ADR 0007](../adr/0007-voiceover-separate-tts.md).

## Constraints
- Video prompts never contain the line and ask for no dialogue. They ask for ambient sound only ([ADR 0016](../adr/0016-clip-sound-under-the-voiceover.md)). Each accepted clip's own audio is checked by STT.
- Shots run with `.foreach()` over a nested workflow that throws only after its own tries run out.
- The `request_id` resume rule of `generateOnce`.

## Steps
1. Video specs: Gemini Omni Flash 1.2 and Seedance 2.0, with OpenAPI schemas and mocks.
2. `planTimeline`: lead-in, tail, at least 8 s, 2 shots over 15 s.
3. `shot = dountil(attempt: video → qc_video) → shot_result`.
4. `qc_video`: video stream, length, 9:16.

## Acceptance checks
```
pnpm test test/pipeline.test.ts test/providers.test.ts
```
Tests: a line over 15 s gets 2 shots; a fal failure on one shot regenerates only that shot; a 16:9 clip fails `qc_video` and is regenerated; a shot failing every try fails the run.

## Out of scope
A VLM check of shots. Automatic fallback to Seedance.
