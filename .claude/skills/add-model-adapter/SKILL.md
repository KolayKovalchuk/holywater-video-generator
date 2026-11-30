---
name: add-model-adapter
description: Add or switch a model behind TtsProvider, SttProvider, VideoProvider (fal) or LlmProvider (Mastra model router). Use when asked to add a new TTS, STT, video or LLM model, a fallback, a new fal endpoint, or to change what is sent to a model.
---

# Add a model adapter

A model is one **spec** file plus one **mock** file, registered by config key. Stages never change.

## fal models (TTS, STT, video)

1. **Get the real schema first.** Never write a mapper from memory or a blog post.
   ```sh
   curl -s "https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=<endpoint-id>" \
     -o src/providers/<kind>/openapi/<key>.json
   ```
   Read the `...Input` and `...Output` schemas in it: enums, min/max, types (Seedance's `duration` is a *string* enum), defaults that matter (MiniMax defaults to hex audio unless `output_format: "url"`; Scribe defaults to `tag_audio_events: true` and `diarize: true`).
   List price: `curl -s "https://fal.ai/api/models?keywords=<name>"` → `pricingInfoOverride`. Unknown price → `estimateCost` returns `null`.

2. **Write `src/providers/<kind>/<key>.ts`** exporting a `FalModelSpec<Req, Res>` (type in `src/providers/fal/transport.ts`). Copy the closest sibling:
   - TTS: `minimax-speech-02-hd.ts`; STT: `elevenlabs-scribe-v2.ts`; video: `gemini-omni-flash-1-2.ts`.
   - `inputSchema`: a `.strict()` zod object of exactly what we send, written from the OpenAPI file.
   - `toInput(req)`: our request → fal input. Provider options live here, never in a stage.
   - `outputSchema` + `fromOutput(raw)`: fal output → our result type. STT must map words to `{ text, start, end }` and drop non-word entries.
   - `estimateCost(req, res)`: list price, rounded to 6 decimals.
   - Doc comment: endpoint, ADR, what is turned off, list price with month.

3. **Write `<key>.mock.ts`** next to it: a `MockResponder` that returns the model's *raw* output format, using helpers in `src/providers/fal/mock-media.ts` (`writeMockTake`, `readMockSpeech`, `mockWordTimings`, `writeMockClip`). It must honour `ctx.speechFault` (TTS) or `ctx.wrongAspect` (video).

4. **Register** the spec in `src/providers/<kind>/registry.ts`. The key is what users put in `TTS_MODEL` / `STT_MODEL` / `VIDEO_MODEL`.

5. **Tests**: `test/providers.test.ts` picks up every registered spec automatically (OpenAPI check, mock round trip). Add a price assertion if the price is known.

6. **Docs**: `.env.example` comment with the new key; if it is a new fallback or a model choice, that is an ADR (use the `repo-docs` skill), not just a config line.

## Hard rules (CLAUDE.md)

- STT requests carry the audio URL and fixed settings only: never the line, no `prompt`, `context` or `keyterms`. Language set, audio-event tags off. `test/providers.test.ts` checks this for every STT spec.
- Video: turn audio off if the schema has a switch (`generate_audio: false`). If it has none, say so in the doc comment; `assemble` drops it anyway.
- Model IDs and settings are config, never hard-coded in a stage.

## LLM models

`LLM_MODEL` is any `provider/model` of Mastra's model router (ADR 0015). Trying one needs no code: set `LLM_MODEL`, `LLM_API_KEY` (that provider's key) and, for costs, `LLM_PRICES`. A start warning says what will not work as configured.

Code is needed only for a provider's effort or other options: add a mapper to `MAPPERS` in `src/providers/llm/options.ts` and a request test to `test/llm-switch.test.ts`. Check option names in the bundled provider schema, e.g. `grep -o 'structuredOutputMode' node_modules/@mastra/core/dist/*.js`. A price used often goes in `LIST_PRICES`. Don't add an AI SDK provider package.

## Check

```sh
pnpm typecheck && pnpm test test/providers.test.ts && pnpm smoke
```
Then one real call at the cheapest setting (see `run-evals-and-paid-checks`).
