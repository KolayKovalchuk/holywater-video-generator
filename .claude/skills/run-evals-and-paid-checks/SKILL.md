---
name: run-evals-and-paid-checks
description: Run real (paid) pipeline runs, the eval set, the LLM comparison and the STT acceptance check safely within budget, and read the results. Use before any command that spends money on fal or Anthropic, or when asked for eval numbers, a version comparison or final videos.
---

# Evals and paid checks

## Before spending anything

1. `pnpm check` is green (offline).
2. `.env` has `FAL_KEY` and `ANTHROPIC_API_KEY`. Never print them.
3. Note the spend so far (see `inspect-run`) and the budget the user set. Stop and report when the next step would cross it.
4. Run the cheapest version first: 360p, one idea, `--only <id>`.

## Commands and list-price costs

| Command | Spends | About |
| --- | --- | --- |
| `pnpm acceptance:stt` | TTS of ~8 short texts, STT ×2 models | $0.05 |
| `pnpm generate "<idea>"` (360p) | LLM + TTS + STT + 8–30 s of video | $0.25–0.50 |
| `pnpm generate --resolution 1080p "<idea>"` | same at 1080p | $1–3.70 |
| `pnpm eval --label <name>` (8 ideas, 360p) | 8 full runs | $3–4 |
| `pnpm eval --script-only --label <name>` | 8 LLM calls | < $0.05 |

Real cost per attempt is in `generation_jobs.cost_usd` (list-price estimates). `--mock` costs nothing and measures nothing real: use it to test the harness only.

## Version comparison (e.g. Haiku vs Sonnet in the script stage)

```sh
pnpm eval --script-only --label haiku-script
LLM_MODEL=anthropic/claude-sonnet-5-5 pnpm eval --script-only --label sonnet-script
pnpm eval:compare evals/report-haiku-script.md evals/report-sonnet-script.md
```
Change one thing per comparison. Read the "Shot prompts" sections side by side: which reads better is a human judgement.

## Reading the report

- Numbers are recomputed from the database; the report keeps only run IDs (hidden block at the end). Don't edit numbers by hand.
- Verbatim pass = STT matched a take within `VERIFY_MAX_TRIES`. An eval never suspends (`--no-review`), so a miss is a failed run with the diff.
- STT false-failure rate = share of human reviews that approved the take (needs real `pnpm review` decisions).
- Every number quoted in a write-up must trace back to a report or a `generation_jobs` row.

## STT acceptance

Any "FALSE PASS (blocker)" row blocks that STT model (ADR 0010): report it, don't paper over it. A "FALSE FAILURE" on a correct take means the normaliser needs a case: add it to `src/text/normalise.test.ts` first, then fix `src/text/normalise.ts` or `numbers.ts`.
