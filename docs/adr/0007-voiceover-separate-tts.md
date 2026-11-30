# 0007 — The line is a separate TTS voiceover, not speech from the video model
Status: Partly superseded by [0016](0016-clip-sound-under-the-voiceover.md)
Date: 2026-11-29
Supersedes [0002](0002-voiceover-no-lip-sync.md).
## Context
The output is one 8–30 s video of 1–2 shots, and the line must be heard word for word, "without paraphrasing by the models" (task, Part 4). The real choice is who produces the voice:
- a separate TTS model, muxed over the video;
- the video model itself. Gemini Omni Flash 1.2 and Seedance 2.0 both generate lip-synced speech from a quoted line in the prompt ([ADR 0006](0006-video-models.md));
- TTS followed by a lip-sync model on a shot with a face.

ADR 0002 compared only a narrator with a lip-sync stage, and missed the video model's own speech. The budget is $20–30 for development.
## Decision
The line is spoken by an off-screen narrator, made with TTS from the exact text and muxed over the video. Nobody speaks on screen.
- The STT verbatim check runs on the TTS audio. A failed check regenerates only the audio.
- The video prompt never contains the quoted line, and it asks for no dialogue. The model's own audio is dropped in `assemble`.
- The audio's length sets the video's length: the shots cover the voiceover, and the total is at least 8 s. A line whose voiceover is longer than 30 s fails before any video is generated.
## Alternatives
- The video model speaks the line: rejected for the PoC.
  - Neither fal nor Google promises word-for-word speech, and the task warns against exactly this kind of paraphrasing.
  - A failed check means regenerating the whole shot (about $1.23 for 10 s at 1080p), with no guarantee that a retry passes.
  - Each shot invents its own voice, so 2 shots can have 2 voices.
  - Clips max out at 15 s, so a long line must be split between shots, and the model must pace each half.
  - Unverified: how often the model gets the words right. A spike (3 quoted lines on Gemini at 360p, about $0.27 each, then STT) would measure it.
- TTS plus a lip-sync model on a face shot: rejected for the PoC. Cost is not the problem: LatentSync on fal is $0.20 for up to 40 s. The problems are an extra model and stage, shots that must show a front-facing face, and a sync check that is hard to automate.
## Consequences
- Easier: the only random step that can break the word-for-word requirement is checked by STT and retried for cents.
- Easier: one voice across both shots, and the line can run across the cut.
- Easier: the shots need no faces or lip movement.
- Harder: the result is less engaging than a character speaking. This is the main trade-off: the product is dialogue-driven series.
- Harder: the video must be sized to the audio, and a short line needs the video padded to 8 s.
- Risk: the video model may still show a character talking, so the lips move while the narrator speaks. Mitigation: no quoted line and "no dialogue" in the video prompt.
- Full Version: an on-screen speaker that keeps the word-for-word guarantee: TTS, then lip-sync onto a face shot, or TTS passed to a video model as reference audio (Seedance 2.0 `audio_urls`; untested whether it lip-syncs to it), with the original TTS track muxed in. See [cut corners](../cut-corners.md).
