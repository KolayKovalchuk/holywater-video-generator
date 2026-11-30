---
name: mastra-workflow-patterns
description: Mastra 1.86 workflow behaviour verified in this repo (restart, timeTravel, suspend/resume in nested loops, foreach, leases, state reader) and where to look up the installed docs. Use before writing or debugging any Mastra workflow, step, resume or review code.
---

# Mastra workflow patterns (verified on @mastra/core 1.86.0)

## Look things up in the installed docs only

```sh
less node_modules/@mastra/core/dist/docs/SKILL.md            # index
ls node_modules/@mastra/core/dist/docs/references | grep -i workflow
less node_modules/@mastra/libsql/dist/docs/references/integrations-databases-libsql.md
```
Most used: `docs-workflows-control-flow.md`, `docs-workflows-suspend-and-resume.md`, `docs-workflows-overview.md` (section "Restarting active workflow runs"), `reference-workflows-step.md`, `reference-workflows-workflow-state-reader.md`. If the docs don't cover something, say so; write a throwaway spike in the scratchpad instead of guessing.

## Behaviour checked by spikes and tests in this repo

| Situation | What happens |
| --- | --- |
| Process killed mid-step, then `run.restart()` in a new process | Throws `WORKFLOW_RESTART_RUN_OWNED` until the dead process's lease expires (`MASTRA_AGENT_THREAD_LEASE_TTL_MS`, default 15 s), then re-runs **only the interrupted step** from its start. Earlier steps are not re-run. |
| `run.restart()` on a **failed** run | Returns `failed` again; it does not re-run anything. |
| `run.timeTravel({ step: '<top-level step id>' })` on a failed run | Re-runs from that step using the stored snapshot input and continues to the end. Works through `.foreach()` over nested `.dountil()` workflows. Used by `resumeRun` for failed runs. |
| `run.timeTravel({ step })` with no `inputData`, on a step inside `.dountil()` | Starts from the **previous step's output**, not from the failed iteration's input: the loop's state is lost. Pass `inputData: state.steps[step].payload`, which is the current iteration's input. `loopInput` in `runs.ts` does this. |
| `run.timeTravel({ step: '<loop body id>', inputData })` after the gate step failed | Re-enters the loop with that state. The previous step's stored output is replaced by `inputData`. A run killed during it can be restarted as usual. |
| Payload of a failed `.foreach()` step | One item, not the array. Take the array from the previous step's `output`. |
| `suspend()` inside a nested workflow inside `.dountil()` | `result.status === 'suspended'`, `result.suspended = [['voiceover-round','review']]`. `run.resume({ resumeData })` without `step` resumes it, also from a new process (`workflow.createRun({ runId })`). The step re-runs with the same `inputData` plus `resumeData`. |
| Loop body input | Each `.dountil()` iteration gets the previous iteration's output as `inputData`, validated against the body's (and a nested workflow's first step's) input schema: undeclared keys are dropped. |
| `getStepResultAsync('<id>')` | Works for top-level steps from a later top-level step (`plan_shots` reads `script_result`, `assemble` reads `voiceover_result`). Not for reading parent steps from inside a nested workflow: pass data in the input instead. |
| `workflow.getWorkflowRunById(runId)` | Returns `{ status, payload (the run input), result, error, steps, ... }`. Nested step IDs look like `voiceover-round.voiceover-take.tts` and `shot[0].shot-attempt.video`. |
| `createWorkflowStateReader(state).getSuspendedStep()?.suspendPayload` | The payload passed to `suspend()`: how `pnpm review` reads the take to show. |
| Nested workflow run IDs | Can change on recovery; use the top-level `runId` carried in `inputData.ctx` for idempotency keys. |
| Tracing: an exit without `observability.shutdown()` | The last batch (up to 5 s) is lost. A short run saves nothing. `runCli` closes every runtime it opened. |
| Tracing: an agent that is not registered in Mastra | No spans, unless the call gets `tracingContext: { currentSpan }`. |
| Tracing: `run.resume()` / `run.restart()` / `run.timeTravel()` | `resume` continues the trace. The other two start a new one: pass `tracingOptions` again. Spans of a killed process stay open. |
| Tracing: a step that returns normally after a failed attempt | Its span says "success". The paid-call span under it has the job's status. |
| `mastra dev` | Listens on all network interfaces unless the Mastra config sets `server.host`. |
| Step errors | Become `result.error` with the original message; `StageError` messages start with `[stage]`. |

## Settings used here

- `new Mastra({ workflows, storage: new LibSQLStore({ id, url: 'file:runs/mastra.db' }), logger: new ConsoleLogger({ level: 'silent' }) })`; `MASTRA_LOG_LEVEL=debug` to see Mastra's own logs.
- `options: { autoRestartActiveRuns: false }`: runs are restarted only by `pnpm resume`.
- Lease TTL for tests: `process.env.MASTRA_AGENT_THREAD_LEASE_TTL_MS = '2000'`.

## Spike template

Put spikes in the session scratchpad, never in the repo. Run a two-process test with a bash script (macOS has no `timeout` command; zsh aborts on unmatched globs, so use `rm -f` on explicit names).
