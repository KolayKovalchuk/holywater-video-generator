# 0015 — Any model of Mastra's router can be the script LLM
Status: Accepted
Date: 2026-11-30
Supersedes the "API-enforced JSON only", fallback and `ANTHROPIC_API_KEY` parts of [0011](0011-llm-claude-haiku-5-5.md); the rest stands.
## Context
[ADR 0011](0011-llm-claude-haiku-5-5.md) puts the model string in config, but the code worked only for the models it names. The key check knew two providers. JSON was always requested through the API. Effort was sent to every Claude and Gemini model, also to those that list no effort levels. Any other model had no price. I want to try any LLM without changing code.
## Decision
- `LLM_MODEL` takes any `provider/model` of Mastra's model router. Haiku 5.5 stays the default. The models ADR 0011 names as upgrade and fallback are only suggestions.
- `LLM_API_KEY` is the key of that model's provider, whichever it is. It is passed to the router explicitly, so a vendor variable such as `ANTHROPIC_API_KEY` is never read.
- `resume` and `review` refuse a run whose LLM provider is not the one in `LLM_MODEL`. Otherwise one vendor's key would be sent to another.
- What a model supports comes from the registry in the installed `@mastra/core`, through its exported functions: native JSON and effort levels.
- JSON: the API enforces it where the model supports that. Otherwise Mastra puts the schema in the prompt (`jsonPromptInjection: 'auto'`). Zod checks the reply in both cases.
- Effort is sent only if the provider has an options mapper and the model lists that effort value.
- Prices: `LLM_PRICES` in config, by model string, wins over the built-in list prices. With neither, the cost is `null`, never 0, and totals count such calls separately.
- An unknown provider or a missing key fails at start. A model missing from the registry only warns, because the registry can be older than the model.
## Alternatives
- The AI SDK directly: rejected. The router already uses AI SDK providers inside. Using it directly adds a package and a map entry per provider, and effort, keys and prices still need our own code.
- All LLMs through one gateway, such as OpenRouter: rejected as the only way. It is one key, but a middleman in every call. It still works as one more provider of the router.
- A list of allowed models in our code: rejected. Every new model would need a code change.
- One variable per vendor (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, ...), as the router reads by default: rejected. It allows switching back and forth without changing the key, but the names differ per provider, some have two, and our code has to look them up.
## Consequences
- Easier: a new LLM is two variables, `LLM_MODEL` and `LLM_API_KEY`.
- Easier: the word-for-word guarantee does not depend on the model. Masking and the output check are in the `script` stage.
- Harder: a model with no native JSON fails the schema check more often. Each failure uses up a script attempt.
- Harder: a provider with no options mapper ignores `LLM_EFFORT`, with a warning at start.
- Harder: switching the provider means changing both variables. Resuming an older run means setting them back.
- Harder: a few router providers need more than one key (for example an account ID in the URL). The start check covers only the key, so a missing value fails in `script`, before any media is paid for.
- Not checked: real replies of models other than those ADR 0011 compares. The tests check the request that is sent, with no network.
- Full Version: prices and capabilities refreshed from a model catalogue, and each model checked by the eval set before use.
