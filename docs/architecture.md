# Architecture

## Overview
TODO (Phase 3)

## Orchestration
The pipeline is one Mastra workflow with one step per stage. Each step has typed (zod) input and output schemas.
Regenerate loops use `.dountil()`. Shots run via `.foreach()`, each as a nested per-shot workflow with its own regenerate loop.
An interrupted run resumes via `run.restart()`. See [ADR 0004](adr/0004-orchestrator-mastra.md).

## Stages
TODO (Phase 3)

## State and storage
- Workflow snapshots: a libSQL file. Path: TODO(Mykola) (suggested `runs/mastra.db`).
- Media artifacts: the filesystem, under `runs/<runId>/`.
- `generation_jobs` table: in the same libSQL file. Schema: TODO (Phase 3).

## Error policy
TODO (Phase 3)

## Human-in-the-loop
TODO (Phase 3)

## Observability
TODO (Phase 3)

## Decisions (ADRs)
- [0001](adr/0001-spoken-line-marked-by-quotes.md) — The spoken line is the quoted text, else the whole input.
- [0002](adr/0002-voiceover-no-lip-sync.md) — Voiceover narrator, no on-screen speaker.
- [0003](adr/0003-english-only.md) — English-only lines.
- [0004](adr/0004-orchestrator-mastra.md) — Mastra workflows as the orchestrator, libSQL for workflow state.
