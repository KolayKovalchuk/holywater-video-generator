# 0013 — `qc_final` checks the final file with probe only; subtitles on by default
Status: Partly superseded by [0016](0016-clip-sound-under-the-voiceover.md)
Date: 2026-11-30
## Context
`verify_audio` checks each TTS take with STT before any video is generated ([ADR 0007](0007-voiceover-separate-tts.md), [ADR 0010](0010-stt-elevenlabs-scribe.md)). Below the retry cap a mismatch regenerates the audio. At the cap a human reviews the take ([ADR 0009](0009-human-review-after-verify-cap.md)). `assemble` then re-encodes the shots, replaces their audio with that take and can burn in subtitles from the STT word timings ([ADR 0012](0012-assembly-ffmpeg-cli.md)). Two things were left open:
- What `qc_final` checks. TTS is the only random step that can change the words, and `verify_audio` already checks it. `assemble` is deterministic, but a bug in it can still put out the wrong file: a wrong audio track, a voiceover cut short by the video length, or no audio at all.
- Whether subtitles are always burned in, optional, or off.
## Decision
**`qc_final` uses probe checks only, through the `media` module.** It makes no paid call. It checks that:
- the file is 8–30 s long and 9:16;
- it has a video stream and an audio stream;
- the audio is at least as long as the verified take, so nothing was cut off;
- the video is at least as long as the verified take.

A failed check fails the run with a clear report. Nothing is regenerated, because the cause is an assembly bug, not a random generation. Duration comparisons allow a small tolerance, which is set in config. `pnpm smoke` runs `assemble` and `qc_final` on test media, so an assembly bug shows up before any paid run.

**Subtitles are burned in by default.** `--no-subtitles` on `pnpm generate` turns them off.
- The text comes from the input line, never from the transcript, so the subtitles show the exact words.
- The timing comes from the word timings of the verified take's STT result. No extra call is made.
## Alternatives
- **STT on the audio of `final.mp4`:** rejected.
  - It checks for an assembly bug, which no per-run action fixes. Retrying TTS doesn't fix it, and neither does a human review.
  - It adds a paid call to every run, and an upload of the local file to fal storage.
  - It needs a skip rule for human-verified takes, which fail STT by definition.
  - STT can read re-encoded audio differently and fail a correct file.
  - A deterministic bug is found once, by a test, not on every run.
- **STT on the final file in `pnpm eval` only:** not adopted for now. It would catch an assembly regression across the eval set without a paid call on every run. It can be added if the probe checks and `pnpm smoke` miss a real bug.
- **Subtitles always on, with no flag:** rejected. A clean video with no subtitles can't be produced, for example for a platform that adds its own captions.
- **Subtitles off by default:** rejected. Vertical feeds often autoplay muted, and the line is the point of the video.
- **Subtitle text from the transcript:** rejected. STT can mishear a word, and the input holds the exact line.
## Consequences
- Easier: `qc_final` is free, offline and deterministic, and every STT call stays in `verify_audio`.
- Easier: subtitles need no extra call, and their words always match the line.
- Harder: the final file is never listened to by a model. The word-for-word guarantee rests on `verify_audio` plus `assemble` being correct, and `pnpm smoke` tests the second.
- Risk: an assembly bug that keeps the length right but plays the wrong audio, such as a mapped track that is not the voiceover. Mitigation: `assemble` drops the video model's audio before muxing (ADR 0007), so the voiceover is the only audio input, and `pnpm smoke` checks the mux on test media.
- Risk: on a human-verified take, the transcript words differ from the line, so the subtitle timings can't be mapped one to one. Mitigation: line words are matched to transcript words with the same word diff that `verify_audio` uses, and an unmatched word takes its timing from its neighbours.
- Full Version: an STT or audio-fingerprint check of the final file in evals, and subtitle styling and position in config.
