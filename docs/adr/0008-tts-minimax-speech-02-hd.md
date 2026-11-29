# 0008 — MiniMax Speech-02 HD through fal for the voiceover
Status: Accepted
Date: 2026-11-29
## Context
The line is spoken by an off-screen narrator made with TTS, and an STT check makes sure it is read word for word ([ADR 0007](0007-voiceover-separate-tts.md)). Lines are English only ([ADR 0003](0003-english-only.md)) and 8–30 s long, which is about 450 characters at most. At that length every top model costs cents per take, so price does not decide. What decides:
- Word-for-word reliability: every dropped or repeated word fails the check and costs a retry.
- One voice across both shots and across retries.
- Delivery good enough for a dialogue-driven drama.
- Fit with the stack: video already goes through fal ([ADR 0005](0005-video-provider-fal.md)).
## Decision
MiniMax Speech-02 HD (`fal-ai/minimax/speech-02-hd`) through fal:
- Called through the same `@fal-ai/client` queue flow as video, with `request_id` stored in `generation_jobs`, behind our own `TtsProvider` interface.
- One preset English voice, with voice ID, speed and emotion set in config, not in code. Every line and every retry uses the same voice.
- A failed STT check regenerates only the audio, with the same settings.

Why MiniMax Speech-02 HD:
- It is #3 on Hugging Face TTS Arena V2, the highest of the three candidates we considered.
- It reads the exact text reliably and sounds the same from take to take, so the STT check should rarely need a retry.
- It is on fal, so it needs no new account, key or client.
- It has an `emotion` parameter, which gives some control over the delivery without changing the text.

Fallback: Eleven Multilingual v2 on fal, chosen for its stable output. Switching is a config change plus one input mapper.

The price is an estimate: about $0.10 per 1,000 characters (fal list price, to verify), so about $0.05 for a 30 s line. The real cost is what fal charges, recorded in `generation_jobs`.
## Alternatives
- Eleven v3: #8 on the arena and the most expressive, with inline audio tags such as `[whispers]`. Rejected because it is known to drop or repeat words and to vary between takes, which means more failed checks and a voice that can change on a retry. Its agent skills for coding tools target the ElevenLabs SDK, not fal, and save little time for a single TTS call.
- Inworld TTS 1.5 Max: #5 on the arena and the cheapest. Rejected because it is not on fal, so it needs another vendor and integration, and its strengths (price and latency) do not matter here.
- MiniMax Speech-2.6 HD: newer and also on fal, but the arena ranks 02 HD. It is a one-line switch if 02 HD falls short.
## Consequences
- Easier: one vendor, key and client for both video and audio.
- Easier: stable output keeps STT retries rare, and one voice runs across the cut.
- Harder: less control over the delivery than Eleven v3's audio tags. The `emotion` parameter is a single setting per line.
- Risk: arena rankings are for general English speech, not dramatic lines. Mitigation: in the Phase 2 spike, run 3 real lines through 02 HD and Eleven v3, 3 takes each, through the STT check. Compare failure counts and listen to them side by side.
- Full Version: the LLM picks the emotion (or v3 audio tags) per line, and there is a voice per character. See [cut corners](../cut-corners.md).
