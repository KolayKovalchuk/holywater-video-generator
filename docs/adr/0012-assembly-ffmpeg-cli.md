# 0012 — FFmpeg from npm (node-av) for assembly and media checks
Status: Accepted
Date: 2026-11-30
## Context
`assemble` joins 1–2 shots, replaces their audio with the verified voiceover ([ADR 0007](0007-voiceover-separate-tts.md)) and can burn in subtitles from the STT word timings ([ADR 0010](0010-stt-elevenlabs-scribe.md)). `qc_video` and `qc_final` check length, 9:16 and that the streams are there. The PoC must run after a clean clone with `pnpm install` and one command, so a reviewer should not have to install FFmpeg. Steps must not block the event loop ([ADR 0004](0004-orchestrator-mastra.md)).
## Decision
FFmpeg comes from npm through node-av (pin version 7.1.0, FFmpeg 8.1.3). This is a conscious cut corner, see [cut corners](../cut-corners.md).
- `@seydx/node-av-ffmpeg` installs the FFmpeg CLI for the host platform through `optionalDependencies`, with no download script. `ffmpegPath()` from `node-av/ffmpeg` gives its path.
- `assemble` runs that CLI as a child process. Probing uses node-av's `probe()` from `node-av/api` (duration, streams, codec, size), because the package ships no ffprobe.
- One `media` module wraps both. Nothing else calls FFmpeg or node-av. Its probe result is mapped to our own zod schema.
- `FFMPEG_PATH` in config overrides the bundled binary, for example with a system FFmpeg.
- `node-av`'s install script only checks that its platform package is there. It goes into pnpm's build-script allowlist, so the install has no warning.
- `pnpm generate` and `pnpm smoke` check at start that the binary runs and has the `subtitles` filter.
- Clips are always re-encoded, never stream-copied, so shots with different codecs or timebases still join. 1–2 short clips take seconds.
- `pnpm smoke` makes its test media with the same FFmpeg, so it stays offline. CI needs no FFmpeg setup step.
## Alternatives
- System FFmpeg and ffprobe from PATH: the Full Version. Rejected for the PoC because every reviewer must install FFmpeg before the clean-clone test.
- ffmpeg-static / ffprobe-static: ship FFmpeg 6.0 builds, and download them in an install script that pnpm 10 blocks by default.
- fluent-ffmpeg: a builder over the same CLI. Rejected: deprecated on npm, and a few fixed commands need no builder.
- Mediabunny: pure TypeScript, but in Node its codecs come from `@mediabunny/server`, which is built on node-av. Its docs show no concat, audio-track swap or subtitle burn-in.
- Remotion: bundles an older FFmpeg and a headless Chrome. Far more than concat, mux and subtitles need.
- A hosted render API (fal's FFmpeg endpoints, Shotstack): each step becomes an upload, a paid call and another job to resume, for work that takes seconds locally.
## Consequences
- Easier: nothing to install beyond `pnpm install`, on macOS, Linux and Windows. Assembly is free, offline and deterministic.
- Harder: a 63 MB binary per platform in `node_modules`, and a native add-on that needs Node 22.18+.
- Risk: one maintainer. Mitigation: `FFMPEG_PATH` switches to a system FFmpeg, and only the `media` module changes.
- Risk: libass is in the build flags (`--enable-libass`), but burn-in is untested. Mitigation: the Phase 2 spike burns a test subtitle. If it fails, use a system FFmpeg through `FFMPEG_PATH`.
- Full Version: FFmpeg and ffprobe installed in the worker's container image at a pinned version, with OS security updates and no native add-on in the app. node-av is dropped. Only the `media` module changes: the binary path and the probe, which moves to ffprobe's JSON output.
