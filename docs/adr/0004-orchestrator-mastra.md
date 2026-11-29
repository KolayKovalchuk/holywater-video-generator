# 0004 — Mastra workflows as the orchestrator, libSQL for workflow state
Status: Accepted
Date: 2026-11-29
## Context
The pipeline needs orchestration with typed stage artifacts, regenerate loops, per-shot parallelism and crash-resume that does not pay twice for the same generation. The production design also needs human-in-the-loop. The PoC has a 19-hour budget, must run with one command, and uses a TypeScript stack.
## Decision
Mastra workflows (`@mastra/core`, pin version 1.86.0) are the orchestrator. Workflow state lives in libSQL (`@mastra/libsql`, a SQLite file URL) for the PoC. Why Mastra:
- It is TypeScript-first. LangGraph.js follows the Python-first LangGraph, and new features land in Python first.
- It is developed fast and actively supported, which helps long-term product development.
- It fits a TypeScript stack (NestJS / Next.js) better.
- It covers the orchestration this pipeline needs: typed steps, loops, parallel/foreach, suspend/resume for human-in-the-loop, restart of interrupted runs, tracing, evals.

Crash-resume: `run.restart()` resumes from the last active step, and the interrupted step re-runs from its start. On server boot, `mastra.restartAllActiveWorkflowRuns()` restarts stopped runs ([docs](https://mastra.ai/docs/workflows/overview.md), "Restarting active workflow runs"). libSQL instead of Postgres is a conscious cut corner: no Docker or infra, it keeps "one command", and `@mastra/libsql` supports run leases (as do the in-memory store and `@mastra/pg`). Licence: Apache 2.0, except `ee/` directories (enterprise licence, not needed here).
## Alternatives
- LangGraph.js: equal on crash-resume, stronger built-in retry/timeout and partial-failure handling. Rejected for TS-first fit and developer experience. Full comparison: research doc `research-mastra-crash-resume.md` (not in the repo).
- Plain TS runner: simplest. Rejected because resume, retries and human-in-the-loop would be hand-built, and it doesn't show the target stack.
- Temporal / Inngest directly: production-grade, too heavy for the PoC. The Inngest engine for Mastra does not support `restart()` (source unconfirmed: confirm it only if Inngest becomes the choice).
- Postgres for state: the production choice, deferred. See [cut corners](../cut-corners.md).
## Consequences
- Easier: per-step zod input/output schemas map 1:1 to stage artifacts; built-in tracing and scorers for Part 3 metrics; suspend/resume for the production human-in-the-loop.
- Risk: recovery logic changed recently. Mitigation: a kill-and-resume spike before building on it.
- Risk: `restart()` throws `WORKFLOW_RESTART_RUN_OWNED` while the run lease is held (default `leaseTtlMs` 15 s), so a CLI resume waits ~15 s. Mitigation: `pnpm resume <runId>` explains the wait or retries until the lease expires.
- Risk: in `.parallel()`, a throwing step fails the whole block ([docs](https://mastra.ai/docs/workflows/control-flow.md)). Mitigation: each shot runs as a nested workflow with its own regenerate loop that only throws after its tries run out.
- Risk: retries are `retryConfig` (`attempts`, `delay`) and step `retries`; no backoff and no step timeout are documented ([docs](https://mastra.ai/docs/workflows/error-handling.md)). Mitigation: paid calls go through one `generateOnce` wrapper (timeouts, backoff, job-id persistence, idempotency key); details in [architecture](../architecture.md).
- Risk: a step that blocks the event loop longer than the lease can lose ownership. Mitigation: no long synchronous CPU work in steps; FFmpeg runs as a child process.
- Risk: fast API churn. Mitigation: the future `CLAUDE.md` points to the installed package docs (`node_modules/@mastra/core/dist/docs/`) as the API reference, not memory or old examples.
- Full Version: `@mastra/pg` (Postgres) for state, object storage for media, Temporal-backed execution (a Temporal integration for Mastra exists, Mastra blog, May 2026).
