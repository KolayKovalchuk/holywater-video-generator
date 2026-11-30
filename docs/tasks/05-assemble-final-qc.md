# 05 — `assemble`, `qc_final`, `pnpm smoke`

## Goal
The shots are joined into an 8–30 s 1080×1920 file with the verified voiceover over the clips' own sound and the line burned in as subtitles; `qc_final` checks the file with probes only. `pnpm smoke` proves all of it offline.

## Context
- [architecture.md](../architecture.md): "`assemble`", "`qc_final`".
- [ADR 0012](../adr/0012-assembly-ffmpeg-cli.md), [ADR 0013](../adr/0013-final-probe-check-and-subtitles.md).

## Constraints
- Clips are always re-encoded. A clip's own sound is mixed in only if `verify_clip_audio` heard no words in it ([ADR 0016](../adr/0016-clip-sound-under-the-voiceover.md)).
- Subtitle text comes from the line, timing from the verified take's STT words, matched with the `verify_audio` alignment.
- `qc_final` makes no paid call and regenerates nothing. Tolerances are config.
- `pnpm generate` and `pnpm smoke` check FFmpeg and its `subtitles` filter at start.

## Steps
1. `src/media/assemble.ts`: one FFmpeg pass.
2. `src/text/subtitle-timing.ts` and `src/media/subtitles.ts` (ASS).
3. `assemble` and `qc_final` steps.
4. `src/cli/smoke.ts`: FFmpeg check; the whole pipeline on mocks; the mux (voice while it speaks, silence after it although the clips carry a tone); a burned-in test subtitle; `qc_final` catching a cut-off voiceover.

## Acceptance checks
```
pnpm smoke
pnpm generate "<idea>"       # first paid run, 360p
```

## Out of scope
Subtitle styling in config. STT on the final file.
