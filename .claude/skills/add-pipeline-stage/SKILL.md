---
name: add-pipeline-stage
description: Add, change or reorder a stage (step) of the Mastra video pipeline, or change a stage's schema, loop or gate. Use for any change in src/workflow/ such as a new QC check, a new paid step, a new loop, or a human-in-the-loop point.
---

# Add or change a pipeline stage

Read first: the stage's section in `docs/architecture.md`, the ADRs it links, and `mastra-workflow-patterns`. If code and docs disagree, stop and ask.

## Where things go

| What | File |
| --- | --- |
| zod schemas of every step's input/output | `src/workflow/schemas.ts` |
| step factories `createXStep(deps)` | `src/workflow/steps/<stage>.ts` |
| composition (`.then`, `.dountil`, `.foreach`) | `src/workflow/pipeline.ts` |
| start / resume / review | `src/workflow/runs.ts` |
| run folder paths | `src/workflow/paths.ts` |

## Recipe

1. **Schema**: add or extend a schema in `schemas.ts`. Carry `ctx: RunCtxSchema` (it holds the top-level `runId`, `runDir` and frozen `settings`). Settings that change output go in `RunSettingsSchema` (`src/config/config.ts`), with an env key in `EnvSchema` and `.env.example`.
2. **Step**: `createStep({ id, description, inputSchema, outputSchema, execute })` in a factory that closes over `deps: PipelineDeps`. Use `inputData.ctx.runId` for job keys, never `execute`'s `runId` inside nested workflows.
3. **Paid call**: only through `generateOnceQueued` (fal) or `generateOnceSync` (LLM) from `src/generation/generate-once.ts`, with `{ runId, stage, shotIndex, attempt, providerKind, model }`. Add the stage to `STAGES` in `src/db/jobs.ts` if it is new.
4. **Regenerate loop**: a body step that increments `attempt` and returns `ok`, inside `.dountil(body, ({ inputData }) => inputData.ok || inputData.attempt >= cap)`, then a `*_result` gate step that throws `StageError(stage, report)` when `!ok`. Catch `GenerationFailedError` in the body and return a failed attempt; let other errors throw.
5. **Parallel work**: `.foreach(nestedWorkflow, { concurrency })`. The nested workflow loops internally and throws only after its own cap (a throwing step fails the whole block).
6. **Media**: only through `src/media/index.ts`. FFmpeg runs as a child process; no long synchronous CPU work in a step.
7. **Human-in-the-loop**: `suspendSchema` + `resumeSchema`, `return await suspend(payload)` when `!resumeData`. Respect `ctx.settings.options.review` (`--no-review` must never suspend). Record the decision in `verify_decisions` or a new table in the same libSQL file.
8. **Logs**: `deps.logger.info('<stage> ...: <event>', { key: value })`.

## Tests (mock providers, no network)

Add cases to `test/pipeline.test.ts` using `mockRuntime(dir, { faults })` from `test/helpers.ts`:
- `faults.failJobs[endpointId] = [n]`: the n-th job to that endpoint fails.
- `faults.speech['n'] = 'drop' | 'swap' | 'add'`: the n-th TTS take speaks a changed line.
- `faults.wrongAspect[endpointId] = [n]`: the n-th clip is 16:9.
- `faults.clipSpeech[endpointId]['n'] = 'words'`: words can be heard in the n-th clip. `faults.silentClip[endpointId] = [n]`: the n-th clip has no audio track.
Indices count across the mock folder, so use a fresh temp dir per test. Assert on `generation_jobs` rows (`rt.jobs.listByRun`) and `verify_decisions`, not on logs. If the change touches resume, extend `test/crash-resume.test.ts`.

## Then

- `pnpm check`.
- Update the stage's section, the diagram, the error-policy table and the run-folder table in `docs/architecture.md`, and the stage table in `CLAUDE.md` (use `repo-docs`).
