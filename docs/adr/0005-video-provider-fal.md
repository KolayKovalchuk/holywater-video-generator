# 0005 — fal queue API through `@fal-ai/client`, behind our own VideoProvider
Status: Accepted
Date: 2026-11-29
## Context
The pipeline generates its shots automatically, and a run must resume after a crash without paying twice for a generation. Video model quality and prices change monthly, so the model must be swappable without code changes in the pipeline. The models themselves are chosen in [ADR 0006](0006-video-models.md).
## Decision
- Call fal through the `@fal-ai/client` queue API: submit → persist `request_id` in the `generation_jobs` table → poll status → fetch result → download the mp4.
- Hide this behind our own `VideoProvider` interface, with one input mapper per model. The mapper converts our `Shot` into that model's input and is validated against the model's fal OpenAPI schema.
- The model is chosen in config (e.g. `VIDEO_MODEL=gemini-omni-flash-1.2|seedance-2`), not in code.
## Alternatives
- Vercel AI SDK `experimental_generateVideo` with `@ai-sdk/fal`: rejected. It wraps submit, poll and download in one await and does not expose the fal `request_id` before completion, so a crash mid-generation means paying again on resume. Its video API is marked experimental, and model-specific options still go through `providerOptions`, so per-model mappers are needed anyway.
## Consequences
- Easier: switching models is a config change plus one mapper.
- Easier: resume can re-poll a paid job by `request_id` instead of resubmitting it.
- Harder: one mapper and one mock per model.
- Risk: fal endpoints change.
- Full Version: a model registry with per-model evals. See [architecture](../architecture.md).
