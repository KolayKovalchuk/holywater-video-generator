# 0014 — With no quotes, the script LLM sees the idea
Status: Accepted
Date: 2026-11-30
Supersedes the "line never reaches the LLM" part of [0011](0011-llm-claude-haiku-5-5.md) for ideas with no quotes; the rest stands.
## Context
With no quotes, the whole input is the line ([ADR 0001](0001-spoken-line-marked-by-quotes.md)). [ADR 0011](0011-llm-claude-haiku-5-5.md) replaces the line with `[LINE]` before the LLM call. Together they send the LLM only `[LINE]`, so it invents a scene. The voiceover and subtitles are right, but the pictures have nothing to do with the idea.

Masking is not what makes the spoken words exact. TTS gets the line from the input ([ADR 0007](0007-voiceover-separate-tts.md)), and STT checks the take against the input ([ADR 0010](0010-stt-elevenlabs-scribe.md)). Masking keeps the line out of the video prompts, and the output check does that too.
## Decision
- Idea with quotes: nothing changes. The LLM sees the masked idea and never a quoted part.
- Idea with no quotes: the LLM sees the idea. Its system prompt says that the idea is the spoken line, to show the scene it describes, and not to copy or quote it.
- In both cases an attempt fails if the output contains the line's words as one run, and `plan_shots` checks the video prompts again.
- What is spoken does not change: with no quotes, the whole idea.
## Alternatives
- Keep `[LINE]` only: rejected. The rule has no exception, but a user sees unrelated pictures as a bug.
- Require quotes: rejected. The input is a free-text idea, so this refuses valid input.
- An LLM splits the idea into a line and a scene: rejected, for the same reason as in ADR 0001. It can paraphrase the line.
- Send only keywords or a summary of the idea: rejected. A summary needs another LLM call that sees the idea, and keywords lose who does what.
## Consequences
- Easier: the pictures follow the idea when it has no quotes.
- Harder: for these ideas the output check is the only thing that keeps the line out of the video prompts. It finds the whole line, not parts of it. Parts such as "a lonely astronaut on Mars" may appear, and have to, or the pictures could not match. The video prompts still ask for no dialogue, and the video's own audio is dropped.
- Harder: a very short idea is easy to repeat by accident. For "Rain." every prompt with the word "rain" is rejected. The LLM knows the line here, so it can reword, but the run fails if all attempts repeat it. No media has been paid for by then.
- Harder: an idea with an unclosed quote has no quotes by ADR 0001's rule, so the LLM sees all of it.
- Not changed: stage directions in an idea with no quotes are still read aloud.
- Not checked: how good the real model's pictures are for such ideas. The eval set has one (`no-quotes`).
- Full Version: structured input, with the line and the scene as separate fields. Then no text is both.
