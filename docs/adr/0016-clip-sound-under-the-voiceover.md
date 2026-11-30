# 0016 — The clips' own sound is mixed under the voiceover, unless STT hears words in it
Status: Accepted
Date: 2026-11-30
Supersedes the dropped-audio part of [0006](0006-video-models.md), [0007](0007-voiceover-separate-tts.md) and [0013](0013-final-probe-check-and-subtitles.md). The rest of each stands.
## Context
[ADR 0007](0007-voiceover-separate-tts.md) made the voiceover the only audio, so that no other voice can reach the video. The first real run showed the price: the line takes 2 s, the video is at least 8 s, and most of it was digital silence. The clip that was dropped had a full soundtrack of the scene.

The models make that sound anyway:
- Gemini Omni Flash 1.2 has no audio switch.
- Seedance 2.0 has one, and fal's schema says that the price is the same with audio on (Nov 2026).

What speaks against using it: the clip's audio comes from a model that nobody checks, `verify_audio` runs before any video exists, and nothing listens to the final file. A character who mumbles in the clip would add words that are not in the line.
## Decision
**`assemble` mixes each clip's own sound under the verified voiceover.**
- The voice is at −16 LUFS, as before. The background is at −24 LUFS, and keeps that level while the voice speaks: a background that dips with every line sounds wrong. The levels are config: `VOICE_LUFS` and `BACKGROUND_LUFS`. `BACKGROUND_DUCK_DB` lowers the background under the voice, and is 0 by default.
- Ducking, when it is on, follows the known start and end of the take, not a compressor, so the configured number is the real one.
- The background fades at both ends of every shot. A limiter catches the peaks of the sum.

**A clip's sound is used only if STT heard no words in it.** A new step, `verify_clip_audio`, runs once per shot, after `qc_video` accepted the clip.
- It sends the clip's URL to the STT model of [ADR 0010](0010-stt-elevenlabs-scribe.md), with the same fixed settings and never the line. Any word left after normalisation means that the sound of that clip is left out.
- The answer is one of two: use the sound, or leave it out. The step never regenerates a clip, because a clip costs far more than its sound is worth.
- No verdict counts as "leave it out": a failed job, a refused request, a lost reply, a timeout, or an answer that can't be read. Only a wrong key or an outage fails the run, because a plain resume fixes those.
- A clip with no audio track is not checked, and is silent.

**The requests ask for sound.** The video prompt asks for natural ambient sound only: no voices, narration, singing or music. Seedance gets `generate_audio: true`.
## Alternatives
- Keep the voiceover as the only audio: rejected. Most of a short video is silent.
- Mix without the STT check: rejected. The prompt would be the only guard of the word-for-word requirement, and a prompt is a request, not a guarantee.
- STT on the final mix: rejected for the reasons in [ADR 0013](0013-final-probe-check-and-subtitles.md). It also hears the voiceover, so a background word under it is easy to miss.
- Regenerate a clip that has words: rejected. It pays for a whole shot to fix its sound.
- Remove the voice from the clip with a source-separation model: rejected. Another paid model, and what it leaves behind would need the same check.
- A music or ambience track from a library or a model: rejected. It is another source to license or pay for, and it does not match the picture.
- Ducking on by default (14 dB was tried): rejected after listening. The background is heard to drop and come back.
- A sidechain compressor for the ducking: rejected. How far it lowers the background depends on the voice, and it rises in every pause between words.
## Consequences
- Easier: the scene can be heard, and the levels can be tuned in `.env`. With `--reuse-generations` a video is remixed without new paid jobs.
- Easier: with no sound to use, `assemble` builds the same voiceover-only file as before.
- Harder: one more STT call per shot, and one more stage in the workflow.
- Harder: the voiceover is no longer the only audio input. What keeps other words out is `verify_clip_audio`, the prompt and the tests of the mix, instead of the absence of any other input.
- Risk: STT misses faint or unclear speech, and the words reach the video. Mitigation: the prompt, the 8 LU between voice and background, and a person listens to the final videos before they are shared.
- Risk: STT "hears" words in plain noise, above all Whisper, and a good sound is lost. Accepted: it fails to the safe side, and the log says what was heard.
- Risk: fal's schemas promise mp4 input for Whisper, but not for Scribe, and a real call is untested. Mitigation: a refusal only leaves the sound out, and the log says so. If Scribe refuses, the step needs the audio as its own file.
- Risk: music, or a sound that does not fit, is not detected. Accepted for the PoC.
- Full Version: the sound is checked for speech, music and fit by a model that listens, the voice is removed from clips that have one, and STT runs on the final mix in evals.
