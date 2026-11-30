# 01 — Core runner

## Goal
The pieces every stage builds on: validated config, the `generation_jobs` and `verify_decisions` tables, the `generateOnce` wrapper, the provider interfaces with an offline fake fal queue, the `media` module, and a Mastra runtime with start, resume and review. A test kills a run mid-step and resumes it.

## Context
- [architecture.md](../architecture.md): "Orchestration", "State and storage", "Providers and models".
- [ADR 0004](../adr/0004-orchestrator-mastra.md), [ADR 0005](../adr/0005-video-provider-fal.md), [ADR 0012](../adr/0012-assembly-ffmpeg-cli.md).
- Mastra API: only `node_modules/@mastra/core/dist/docs/`.

## Constraints
- `generation_jobs` is the only store for job state and latency. No manifest. A saved report is a view for people that no code reads.
- A queued job's `request_id` is stored before polling; a job with a `request_id` is polled, never resubmitted.
- Model IDs and settings are config. Run settings are frozen into the workflow input.
- FFmpeg runs as a child process, only through `src/media/`.
- Tests use no network.

## Steps
1. `src/config/config.ts`: zod-validated env, `.env` loading, `RunSettings`.
2. `src/db/`: tables, `JobsRepo`, `DecisionsRepo`.
3. `src/generation/generate-once.ts`: idempotency key, `submitting → submitted → done | failed | expired`, with `not_submitted` and `unconfirmed` for a failed submit, transient retries with backoff, timeouts, `--reuse-generations`.
4. `src/providers/types.ts` and `src/providers/fal/`: real transport, file-backed fake transport, model spec type.
5. `src/media/`: FFmpeg runner and start check, probe mapped to `MediaInfoSchema`, stream lengths, test media.
6. `src/workflow/runtime.ts` and `runs.ts`: Mastra with `LibSQLStore` on `runs/mastra.db`; start, resume (restart or time travel), review.
7. `test/crash-resume.test.ts`: a child process is killed while a video job is pending; the run is resumed in another process.

## Acceptance checks
```
pnpm test test/generate-once.test.ts test/crash-resume.test.ts
```
The resumed run finishes, every paid stage has exactly one `generation_jobs` row, and the fake queue saw no new submission.

## Out of scope
Stage logic beyond what the crash-resume test needs.
