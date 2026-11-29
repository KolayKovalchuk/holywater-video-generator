# Architecture

This file describes how the pipeline is built now: the stages and their schemas, the run folder, state and storage, the error policy and the diagram. It changes whenever the design changes. The reasons behind each choice are in the ADRs in [`adr/`](adr/).

Rules for editing it:
- One home per fact. Why a choice was made, its alternatives, prices and model limits belong in its ADR: link the ADR, don't restate its decision. Shortcuts belong in [cut corners](cut-corners.md), AI mistakes in [the AI log](ai-log.md).
- Before writing a fact here, check whether another doc already holds it.
- Each piece of state has one store. Name that store here, and don't describe a second copy of the same data.
- No list of ADRs here. Every ADR is linked from the section it affects instead.
- Accepted ADRs are never edited, except their Status line. If one is now wrong, write a new ADR that says "Supersedes NNNN" (or "Supersedes the <part> of NNNN; the rest stands"). Set the old ADR's Status to "Superseded by MMMM" (or "Partly superseded by MMMM"). Then point this file's links at the new ADR.

## Overview
TODO: the pipeline diagram (stages, stores, external providers).

## Orchestration
The pipeline is one Mastra workflow with one step per stage. Each step has typed (zod) input and output schemas.
Regenerate loops use `.dountil()`. Shots run via `.foreach()`, each as a nested per-shot workflow with its own regenerate loop.
Crash-resume, state store and known Mastra risks: [ADR 0004](adr/0004-orchestrator-mastra.md).

## Stages
TODO: one subsection per stage, with its input and output schema.

### `script` — LLM provider
Model, upgrade, fallback and why the line never reaches the LLM: [ADR 0011](adr/0011-llm-claude-haiku-5-5.md). The stage calls the LLM only through `LlmProvider`, never Mastra's agent or a vendor SDK directly.

`LlmProvider` has one operation: generate an object from a zod schema, a system prompt and a user prompt. A result carries the parsed object, the model string, input and output tokens, a cost estimate and the latency. The model string comes from config (`LLM_MODEL`). Each provider has its own options mapper for settings such as effort or the structured-output mode, so the stage never sees provider options.

Before the call, the stage replaces the quoted line in the idea with `[LINE]`. After it, the stage fails the attempt if the output contains the line's text. A schema failure is retried with the validation error as feedback, then the run fails.

The call is synchronous and has no `request_id`. Each attempt is still one row in `generation_jobs`, for cost and latency. On resume, a finished `script` step is not re-run, because its output is in the Mastra snapshot; an interrupted one is re-run, which costs cents.
### `tts` — Voiceover provider
Why the line is a separate voiceover, and how its length sets the video length: [ADR 0007](adr/0007-voiceover-separate-tts.md). Model, fallback and voice settings: [ADR 0008](adr/0008-tts-minimax-speech-02-hd.md). The stage calls fal only through `TtsProvider`, never the fal client directly.

`TtsProvider` has the same three operations as `VideoProvider`: submit a line with the voice settings, get status and get result. A result carries the audio URL, the real duration, a cost estimate and the latency. Each model has its own input mapper.

Resume follows the same rule as [`video`](#video--video-provider): the `request_id` goes into `generation_jobs` before polling, and a job with a `request_id` is never resubmitted.
### `verify_audio` — STT provider
Model, fallback, request settings and the rule that the request never contains the line: [ADR 0010](adr/0010-stt-elevenlabs-scribe.md). Escalation to a human after the retry cap: [ADR 0009](adr/0009-human-review-after-verify-cap.md). The stage calls fal only through `SttProvider`, never the fal client directly.

`SttProvider` has the same three operations as `TtsProvider`: submit an audio URL with the STT settings, get status and get result. A result carries the transcript, a list of words with start and end times in seconds, a cost estimate and the latency. Each model has its own input mapper, and its own output mapper that turns the model's response into that result, so `verify_audio` never sees a model's raw format.

Resume follows the same rule as [`video`](#video--video-provider): the `request_id` goes into `generation_jobs` before polling, and a job with a `request_id` is never resubmitted.
### `video` — Video provider
fal client, per-model mappers and config selection: [ADR 0005](adr/0005-video-provider-fal.md). Which models are used for dev and final runs: [ADR 0006](adr/0006-video-models.md). The stage calls fal only through `VideoProvider`, never the fal client directly.

`VideoProvider` has three operations: submit a shot, which returns the fal `request_id`; get the status of a `request_id`; and get the result of a finished `request_id`. A result carries the video URL, the real duration, width and height, a cost estimate and the latency.

Resume rule:
- The `request_id` is written to a `generation_jobs` row immediately after submit, before polling starts.
- On resume, a shot with a `request_id` and no downloaded file is polled and fetched by that `request_id`. It is never resubmitted.
- A shot is resubmitted only if fal reports the job failed or expired.

Audio: requests set audio off where the model allows it. Why the video's audio is never used, and where it is dropped: [ADR 0007](adr/0007-voiceover-separate-tts.md).

Cost and latency are recorded in `generation_jobs`, one row per attempt, so totals per shot and per run are queries.
### `assemble` — FFmpeg
Where FFmpeg comes from, how media is probed, the start check and the re-encode rule: [ADR 0012](adr/0012-assembly-ffmpeg-cli.md). `assemble`, `qc_video` and `qc_final` call FFmpeg and the probe only through the `media` module, never through a child process or node-av of their own.

What `qc_final` checks, and subtitles on by default: [ADR 0013](adr/0013-final-probe-check-and-subtitles.md).

## Run folder
`runs/<runId>/` holds the run's media files. Layout: TODO.

## State and storage
- Workflow snapshots: a libSQL file. Path: TODO(Mykola) (suggested `runs/mastra.db`).
- Media artifacts: files in the [run folder](#run-folder).
- `generation_jobs` table: in the same libSQL file. The source of truth for every paid call (LLM, video, TTS, STT): one row per attempt with `request_id` (none for LLM calls, which are synchronous), status, cost and latency. Resume reads only this table and the Mastra snapshots. Schema: TODO.
- Run summary: none is written to disk. A `pnpm report <runId>` command that prints one from the database can be added later if needed.

## Error policy
TODO: a table of failure, action and retry limit per stage.

## Human-in-the-loop
- Voiceover: a human reviews the take only after the verify retries run out, and never in `pnpm eval`. Escalation policy, review command and eval mode: [ADR 0009](adr/0009-human-review-after-verify-cap.md).
- Other points: TODO

## Observability
TODO
