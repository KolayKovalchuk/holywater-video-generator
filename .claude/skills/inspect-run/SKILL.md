---
name: inspect-run
description: Inspect a pipeline run by run ID - its status, stage outputs, generation_jobs (status, latency, request IDs), verify decisions and media files - and decide whether to resume, review or re-run it. Use when a run failed, hangs, suspended, or the user asks what a run did.
---

# Inspect a run

State lives in `runs/mastra.db` (or `$DB_URL`): Mastra snapshots, `generation_jobs`, `verify_decisions`. Media and saved reports live in `runs/<runId>/`. Nothing else is a source of truth.

## Quick look

```sh
pnpm report <runId>
```
Every stage, attempt and verdict, plus the command that brings the run back. The saved `report_<UTC time>.md` files in the run folder are older copies of it: don't decide from them. It is read-only, so it is safe on a run that is still going. It leaves out the request inputs and idempotency keys: read those from `generation_jobs`.

Paid calls so far, per model (what they cost is only in the provider dashboards):
```sh
node -e 'import("@libsql/client").then(async ({createClient}) => { const r = await createClient({url:"file:runs/mastra.db"}).execute("SELECT model, COUNT(*) n FROM generation_jobs WHERE model NOT LIKE '"'"'mock:%'"'"' AND reused_from IS NULL GROUP BY model"); console.table(r.rows) })'
```

Workflow status and step outputs: use `peekRun` / `getWorkflowRunById` from `src/workflow/runs.ts` (see `mastra-workflow-patterns` for the state shape).

## Traces

`pnpm studio` (localhost:4111, Observability → Traces) shows each step, every pass of a loop, every paid call and the LLM's input, answer and tokens. Traces are named `run <runId>`: one per start, restart or retry. They explain a run. Don't decide from them what to resume: a killed run loses its last spans and leaves others open.

## Reading `generation_jobs`

| status | Meaning | What resume does |
| --- | --- | --- |
| `not_submitted` | no job exists: wrong key, refused request, no connection | submits the same attempt |
| `unconfirmed` | the reply to the submit was lost; a job may exist | nothing; `--retry` submits again and may pay twice |
| `submitting` | written, submit not confirmed (crash in that window) | resubmits; may be paid twice (cut corner) |
| `submitted` | has a `request_id`, not finished (killed or timed out) | polls that `request_id` |
| `done` | result stored | reuses it, no call |
| `failed` / `expired` | fal said so, or a result kept failing | that attempt stays failed; the loop makes a new attempt |

One row per attempt. `attempt` counts within a stage (and shot). `model` starting with `mock:` is an offline run.

## What to do

| Run status | Command |
| --- | --- |
| interrupted (`running`) | `pnpm resume <runId>` (waits for the lease) |
| failed | read the `[stage]` message; fix the cause (config, key, model); then run the command the CLI prints: `pnpm resume <runId>`, or with `--retry` after a cap or a lost reply |
| suspended | listen to the take path printed, then `pnpm review <runId>` |
| done | `runs/<runId>/final.mp4`; the label says STT-verified or human-verified |

A run started with `--mock` is reopened in mock mode automatically (its settings record `providerMode`).

## Media

`audio/take-<n>.mp3`, `shots/shot-<k>-try-<n>.mp4`, `work/subtitles.ass`, `final.mp4`. To look at a frame:
```sh
$(node -e "import('node-av/ffmpeg').then(m=>console.log(m.ffmpegPath()))") -y -ss 2 -i runs/<runId>/final.mp4 -frames:v 1 -vf scale=360:640 /tmp/frame.png
```
