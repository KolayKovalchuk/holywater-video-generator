# 0010 — ElevenLabs Scribe through fal for the verbatim check
Status: Accepted
Date: 2026-11-29
## Context
`verify_audio` runs STT on each TTS take and compares the normalised transcript with the line ([ADR 0007](0007-voiceover-separate-tts.md)). After the retry cap, a human reviews the take ([ADR 0009](0009-human-review-after-verify-cap.md)). The same STT result gives the word timings for the subtitles. Lines are English only ([ADR 0003](0003-english-only.md)) and 8–30 s long, so every candidate costs cents or less per take, and price does not decide. What decides, in order:
- On fal: no new account, key or client, as for video ([ADR 0005](0005-video-provider-fal.md)) and TTS ([ADR 0008](0008-tts-minimax-speech-02-hd.md)).
- Word-level timestamps, for the subtitles.
- Literal transcription. A model that "hears" a word the TTS dropped makes the check pass when it should fail, and ADR 0009's human review never sees that take.
- Accuracy on numbers and proper names, the main cause of false failures.
## Decision
ElevenLabs Scribe through fal:
- Called through the same `@fal-ai/client` queue flow as video and TTS, with the `request_id` stored in `generation_jobs`, behind our own `SttProvider` interface.
- The language is set to English in the request, not detected. Audio-event tags are turned off, and the normaliser drops any non-word token that still comes back.
- The request never contains the expected line: no prompt, context or keyword list. Such hints pull the transcript toward the text they give, so the check would pass by construction. A test asserts this.
- The fal model ID and the request settings are in config, not in code.

Why Scribe:
- It ranks among the most accurate models on public STT leaderboards (Artificial Analysis).
- It returns a timestamp for every word, so subtitles need no separate alignment step.
- It is on fal, so it needs no new account, key or client.

Fallback: Whisper large-v3 on fal (`fal-ai/whisper`), the well-known baseline. Switching is a config change plus one input mapper and one output mapper.
## Alternatives
- Whisper large-v3 as the main model: kept as the fallback. Rejected as the main model because it is known to invent text on silence and to tidy up speech, which risks false passes.
- Wizper (a faster Whisper on fal): rejected. Speed does not matter for 8–30 s of audio, and it has the same weaknesses as Whisper.
- Deepgram, AssemblyAI, OpenAI transcription models: rejected because they are not on fal, so each means another vendor and integration, as with Inworld in ADR 0008.
- Forced alignment of the known line, with no STT: rejected. It forces the text onto the audio, so a dropped word does not fail cleanly. It would give timings, but not the check.
## Consequences
- Easier: one vendor, key and client for video, TTS and STT. Every paid call goes through one `generation_jobs` flow.
- Easier: the subtitle timings come from the same call as the check.
- Easier: the STT model can be swapped behind `SttProvider` without touching `verify_audio`.
- Harder: Scribe returns numbers and punctuation in its own style, so the normaliser must handle digits against words ("25" against "twenty-five"), casing and punctuation.
- Risk: false passes, which no later stage catches. Mitigation: in the Phase 2 spike, run TTS of each test line with one word removed or swapped and check it against the original line. Any pass is a blocker for this choice, and the fallback is tested the same way.
- Risk: false failures on numbers and names. Mitigation: the same spike runs correct takes of lines with numbers, names and odd punctuation, and the normaliser is fixed until they pass. What is left goes to human review (ADR 0009).
- Full Version: STT strictness set in config ([cut corners](../cut-corners.md)), and a second STT model in agreement mode on takes the first one rejects.
