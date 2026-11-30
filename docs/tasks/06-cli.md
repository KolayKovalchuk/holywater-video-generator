# 06 — CLI and README run section

## Goal
`pnpm generate`, `pnpm resume` and `pnpm review` with readable output and the exit codes of the three end states; the README tells a reviewer how to run them.

## Context
- [architecture.md](../architecture.md): "CLI", "Orchestration".
- [ADR 0009](../adr/0009-human-review-after-verify-cap.md).

## Constraints
- Exit codes: 0 done, 1 failed, 2 bad input or config, 3 suspended for review.
- A missing key, an unknown model or a bad idea fails before any paid call.
- `resume` and `review` reopen a run with the providers it started with (real or mock).
- `review` never restarts an interrupted run.

## Steps
1. `src/cli/common.ts`: config loading, preflight, outcome printing, exit codes.
2. `generate` (`--no-review`, `--no-subtitles`, `--reuse-generations`, `--resolution`, `--mock`), `resume`, `review` (`--decision`, `--note`, or interactive).
3. README: setup, keys, commands, end states, exit codes.

## Acceptance checks
```
pnpm generate --mock "A girl on a rooftop says \"I can see the whole city from here.\""   # exit 0
pnpm generate "x"                                   # without keys: exit 2 with a clear message
pnpm test test/crash-resume.test.ts              # a killed run resumes
```

## Out of scope
A web UI. A `report` command.
