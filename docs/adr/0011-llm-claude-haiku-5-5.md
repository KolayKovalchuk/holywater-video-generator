# 0011 — Claude Haiku 5.5 for the script stage, behind our own LlmProvider
Status: Partly superseded by [0014](0014-llm-sees-an-idea-without-quotes.md) and [0015](0015-any-router-model-as-script-llm.md)
Date: 2026-11-30
## Context
The `script` stage turns the idea into 1–2 shots, each with a visual prompt, as JSON checked against a zod schema. Most of what the plan first gave this stage is now decided elsewhere: the line by a regex ([ADR 0001](0001-spoken-line-marked-by-quotes.md)), the voice in config ([ADR 0008](0008-tts-minimax-speech-02-hd.md)), shot lengths and the number of shots by the voiceover's length ([ADR 0007](0007-voiceover-separate-tts.md), [ADR 0006](0006-video-models.md)). What is left:
- Write a visual prompt for each shot, with one shared description of the character and setting, so 2 shots look like one scene. There is no image model ([cut corners](../cut-corners.md)).
- Keep the line out of the prompts and ask for no dialogue ([ADR 0007](0007-voiceover-separate-tts.md)).

It is one call per run, with a short input and output, so every candidate costs cents or less and price does not decide. What decides:
- Structured output enforced by the API (Mastra passes the zod schema as `response_format`), not only asked for in the prompt.
- Good enough visual writing: a weak shot prompt wastes a video generation ($0.27 for 10 s at 360p, $1.23 at 1080p).
- The model can be swapped in config, like video, TTS and STT.
## Decision
Claude Haiku 5.5 (`anthropic/claude-haiku-5-5` in Mastra's model router), called through our own `LlmProvider` interface:
- The model string is in config (`LLM_MODEL`), not in code. A model from another provider Mastra supports is a config change plus, if needed, one options mapper.
- Provider settings live in the per-provider options mapper. For Anthropic: native JSON output (`structuredOutputMode: "outputFormat"`) and effort `low`, which keeps thinking short for this small task.
- The `script` stage replaces the quoted line in the idea with a placeholder (`[LINE]`) before the call, and fails if the output contains the line's text. The line never reaches the LLM, so it cannot be rewritten into a prompt.

Why Haiku 5.5:
- The task is small and bounded by a schema, so the smallest current Claude model should be enough. The eval comparison checks this (Risks below).
- It supports structured outputs, and it is the cheapest current Claude model: $0.10 / $1M input tokens, $0.50 / $1M output tokens. That is about $0.001 per run (an estimate, assuming about 1.5k input and 1.6k output tokens).
- One vendor and SDK I already use. Moving up to Sonnet 5.5 is a one-line config change.

Upgrade, if the shot prompts fall short: Claude Sonnet 5.5 (`anthropic/claude-sonnet-5-5`), $2 / $10 per 1M tokens.
Fallback, if Anthropic is down: Gemini 3.8 Flash (`google/gemini-3.8-flash`), from a different vendor, as in [ADR 0006](0006-video-models.md). $0.75 / $3.75 per 1M tokens until Dec 31, 2026, then $1.50 / $7.50.

All prices are list prices (Nov 2026). The real cost is recorded in `generation_jobs`.
## Alternatives
- Claude Opus 5.5 or Gemini 4 Argon: the top two on LMArena's creative-writing board (1520 and 1517, Nov 2026), about $0.04 per run. Rejected: about 40× the price for a small, schema-bound task. The eval comparison measures whether a bigger model is needed.
- Claude Sonnet 5.5 as the main model: kept as the upgrade.
- An LLM through fal (`openrouter/router`), to stay with one vendor as in ADRs 0005, 0008 and 0010: rejected. Its docs list no schema parameter, so structured output would not be enforced. The call is synchronous and costs cents, so there is no `request_id` worth persisting for resume.
- Calling a Mastra agent directly inside the step, with no interface of our own: rejected. Tests would have to mock Mastra internals, and provider options and cost recording would spread into the stage.
- No LLM, with a fixed prompt template: rejected. Two shots would get the same or a templated prompt, and the script prompt is the planned "compare pipeline versions" change for Part 3.
## Consequences
- Easier: the model is swapped in config, and tests mock `LlmProvider` with no network.
- Easier: the line cannot leak into the video prompts, by construction, and a test checks it.
- Harder: a second vendor and API key (`ANTHROPIC_API_KEY`) next to fal.
- Risk: Haiku's shot prompts are weaker than a bigger model's. Mitigation: run the eval ideas through Haiku 5.5 and Sonnet 5.5 and compare JSON valid on the first try, no line in the output, and which prompts read better. If Sonnet is clearly better, switch in config. This is also the Part 3 version comparison.
- Risk: Haiku 5.5 has no server-side fallback when it refuses a request. Mitigation: a refusal fails the schema check, the stage retries, then the run fails with the reason.
- Full Version: the model per stage chosen from eval results, and automatic fallback to another vendor after repeated failures.
