# 07 — Evals

## Goal
`pnpm eval` runs a set of 6–8 hard ideas unattended and writes a markdown report whose numbers all come from the database; `pnpm eval:compare` compares two reports.

## Context
- [architecture.md](../architecture.md): "State and storage".
- [ADR 0009](../adr/0009-human-review-after-verify-cap.md) (false-failure rate), [ADR 0011](../adr/0011-llm-claude-haiku-5-5.md) (Haiku vs Sonnet).

## Constraints
- `pnpm eval` never suspends: always `--no-review`.
- The report stores run IDs only; numbers are recomputed from `generation_jobs`, `verify_decisions` and the snapshots.
- Mock reports say so in their header.

## Steps
1. `evals/ideas.json`: a long line, numbers, digits, proper names, two lines, odd punctuation, no quotes; each with its expected line.
2. `src/eval/`: metrics per run, report rendering, run-list block.
3. `pnpm eval` (`--label`, `--only`, `--script-only`, `--mock`) and `pnpm eval:compare`.

## Acceptance checks
```
pnpm eval --mock --label mock     # offline report
pnpm test test/eval.test.ts
pnpm eval --label haiku           # real runs, paid
LLM_MODEL=anthropic/claude-sonnet-5-5 pnpm eval --script-only --label sonnet-script
pnpm eval:compare evals/report-haiku-script.md evals/report-sonnet-script.md
```

## Out of scope
A versioned set of 50+ ideas, CI eval runs, a human rating panel.
