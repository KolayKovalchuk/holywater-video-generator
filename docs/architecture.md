# Architecture

This file describes how the pipeline is built now: the stages and their schemas, the run folder, state and storage, the error policy and the diagram. It changes whenever the design changes. The reasons behind each choice are in the ADRs in [`adr/`](adr/).

Rules for editing it:
- One home per fact. Why a choice was made, its alternatives, prices and model limits belong in its ADR: link the ADR, don't restate its decision. Shortcuts belong in [cut corners](cut-corners.md), AI mistakes in [the AI log](ai-log.md).
- Before writing a fact here, check whether another doc already holds it.
- Each piece of state has one store. Name that store here, and don't describe a second copy of the same data.
- No list of ADRs here. Every ADR is linked from the section it affects instead.
- Accepted ADRs are never edited, except their Status line. If one is now wrong, write a new ADR that says "Supersedes NNNN" (or "Supersedes the <part> of NNNN; the rest stands"). Set the old ADR's Status to "Superseded by MMMM" (or "Partly superseded by MMMM"). Then point this file's links at the new ADR.

## Overview

```mermaid
flowchart TD
  idea([idea, 1-3 sentences]) --> ingest --> parse_line --> script
  script -- "bad schema or line in output, max 3 tries" --> script
  script --> tts --> verify_audio
  verify_audio -- "mismatch, under the cap" --> tts
  verify_audio -- "cap reached" --> review{{"review: suspend, or fail with --no-review"}}
  review -- regenerate --> tts
  review -- "approve (human-verified)" --> plan_shots
  verify_audio -- "match (STT-verified)" --> plan_shots
  plan_shots --> video["video, per shot, in parallel"]
  video --> qc_video
  qc_video -- "fail, under the cap: this shot only" --> video
  qc_video -- pass --> verify_clip_audio
  verify_clip_audio -- "no words: use the clip's sound; else leave it out" --> assemble --> qc_final --> final([runs/runId/final.mp4])

  llm["LlmProvider: Claude Haiku 5.5 via Mastra's model router"] -.-> script
  fal["fal queue: TTS, STT, video providers"] -.-> tts
  fal -.-> verify_audio
  fal -.-> video
  fal -.-> verify_clip_audio
  db[("runs/mastra.db: Mastra snapshots, generation_jobs, verify_decisions, traces")]
  files[("runs/runId/: media files, reports")]
```

Every paid call (LLM, TTS, STT, video) goes through `generateOnce` and writes a `generation_jobs` row. Every step's output is in the Mastra snapshot. The run folder holds only media and saved reports.

## Orchestration
The pipeline is one Mastra workflow with one step per stage. Each step has typed (zod) input and output schemas. The workflow is built in [`src/workflow/pipeline.ts`](../src/workflow/pipeline.ts):

```
ingest → parse_line
→ dountil(script) → script_result
→ voiceover_start → dountil(round: dountil(take: tts → verify_audio) → review) → voiceover_result
→ plan_shots → foreach(shot: dountil(attempt: video → qc_video) → verify_clip_audio → shot_result, concurrency 2)
→ assemble → qc_final
```

Regenerate loops use `.dountil()`. Shots run via `.foreach()`, each as a nested per-shot workflow with its own regenerate loop; a shot throws only after its own tries run out. The `*_result` steps are gates: they turn a loop that ran out of tries into a stage failure with a report.

Nested workflows can get a new run ID when they are recovered, so every step reads the top-level run ID from its input (`ctx.runId`) for its idempotency keys.

Crash-resume, state store and known Mastra risks: [ADR 0004](adr/0004-orchestrator-mastra.md). How resume behaves:
- An interrupted run (status `running`) is restarted with `run.restart()`. The interrupted step runs again from its start; `generateOnce` returns stored results and polls stored request IDs, so no paid job runs twice. While the killed process's lease is still live, `restart()` refuses; `pnpm resume` waits for it to expire (about 15 s) and says so.
- A failed run is re-run from its failed top-level step with `run.timeTravel()`. Finished jobs are reused by their idempotency keys, failed attempts stay failed, a job left `submitted` (a timeout) is polled again, and an attempt left `not_submitted` (a wrong key, no credit at the LLM, an outage) is submitted. A loop that failed partway gets its current round's input from the snapshot: without it, `timeTravel()` would start from the previous step's output and forget the round.
- Two kinds of failed run need `pnpm resume <runId> --retry`, because they cost money. A loop that used up its tries gets one more set of them: attempt numbers keep counting up, and for shots only the failed shot makes new attempts. A job left `unconfirmed` is submitted again. Without `--retry`, resume pays nothing and says so.
- A failed outcome carries `next`: `resume`, `retry`, or `none` when the same input would fail the same way. The CLI prints the matching command.
- A suspended run is continued only by `pnpm review`.

The run's settings (models, voice, caps, lengths, flags, and whether it uses real or mock providers) are frozen into the workflow input when it starts, so `resume` and `review` continue with what the run started with. Schema: `RunSettingsSchema` in [`src/config/config.ts`](../src/config/config.ts).

## Stages

All schemas are in [`src/workflow/schemas.ts`](../src/workflow/schemas.ts). The steps are in [`src/workflow/steps/`](../src/workflow/steps/).

### `ingest` — deterministic
Input `RunInputSchema` (idea + run settings) → output `RunCtxSchema` (run ID, run folder, idea, its hash, settings). Checks that the idea is non-empty, at most 1,000 characters and 1–3 sentences (sentences inside quotes don't count), and creates `runs/<runId>/`. The CLI runs the same check before starting, so bad input exits with code 2 before any paid call.

### `parse_line` — deterministic
Output `ScriptLoopSchema`: the context, the parsed line and an empty script loop state. The line is the quoted text, else the whole input ([ADR 0001](adr/0001-spoken-line-marked-by-quotes.md)); English only ([ADR 0003](adr/0003-english-only.md)). Straight and curly double quotes both count. An idea with several quoted parts speaks all of them, in order, joined by a space. The masked idea replaces every quoted part, and any copy of a part outside the quotes, with `[LINE]`; with no quotes it is only `[LINE]`, and `script` doesn't use it. Copies are found by normalised words ([`src/text/leak.ts`](../src/text/leak.ts)), so case, punctuation, apostrophes and the spelling of numbers don't matter, and one-word parts count too.

### `script` — LLM provider
Default model, upgrade and why a quoted line never reaches the LLM: [ADR 0011](adr/0011-llm-claude-haiku-5-5.md). How any other model is used: [ADR 0015](adr/0015-any-router-model-as-script-llm.md). Why the LLM sees an idea with no quotes: [ADR 0014](adr/0014-llm-sees-an-idea-without-quotes.md). The stage calls the LLM only through `LlmProvider`, never Mastra's agent or a vendor SDK directly.

`LlmProvider` has one operation: generate an object from a zod schema, a system prompt and a user prompt. A result carries the parsed object, the model string and the latency. The model string comes from config (`LLM_MODEL`). Options and warnings are in [`src/providers/llm/options.ts`](../src/providers/llm/options.ts), so the stage never sees provider options. The key is `LLM_API_KEY`, checked before any paid call. `resume` and `review` refuse to run if the provider in `LLM_MODEL` is not the one the run started with, because the key would go to the wrong vendor. At start, commands also warn when effort is not sent or when the schema goes in the prompt.

What the LLM sees depends on the idea. With quotes it is the masked idea, with `[LINE]` in place of the line, and the stage fails if that still holds a quoted part. With no quotes it is the idea itself, and the system prompt says so. After the call, in both cases, the stage fails the attempt if the output contains `[LINE]`, the line's words as one run (after normalisation), or any quoted part of two or more words. `plan_shots` checks the same on the part of each video prompt that the LLM wrote. A schema failure is retried with the validation error as feedback, up to `SCRIPT_MAX_ATTEMPTS` (3) attempts in all, then `script_result` fails the run.

Output `ScriptSchema`: one shared character-and-setting description and exactly 2 shot prompts. The LLM always writes 2 shots because the shot count depends on the voiceover's length, which is known only after TTS. Shot 1 must work alone; a 1-shot video uses shot 1 only.

The call is synchronous and has no `request_id`. Each attempt is still one row in `generation_jobs`, for status and latency. On resume, a finished `script` step is not re-run, because its output is in the Mastra snapshot; an interrupted one is re-run, which costs cents.

### `tts` — Voiceover provider
Why the line is a separate voiceover, and how its length sets the video length: [ADR 0007](adr/0007-voiceover-separate-tts.md). Model, fallback and voice settings: [ADR 0008](adr/0008-tts-minimax-speech-02-hd.md). The stage calls fal only through `TtsProvider`, never the fal client directly.

`TtsProvider` has the same three operations as `VideoProvider`: submit a line with the voice settings, get status and get result. A result carries the audio URL and the duration the model reports, if any. The stage downloads the take to `audio/take-<n>.mp3` and probes it: the probe is the real duration. A take over 30 s fails the run before any video is generated. Each model has its own input mapper.

Resume follows the same rule as [`video`](#video--video-provider): the `request_id` goes into `generation_jobs` before polling, and a job with a `request_id` is never resubmitted.

### `verify_audio` — STT provider
Model, fallback, request settings and the rule that the request never contains the line: [ADR 0010](adr/0010-stt-elevenlabs-scribe.md). Escalation to a human after the retry cap: [ADR 0009](adr/0009-human-review-after-verify-cap.md). The stage calls fal only through `SttProvider`, never the fal client directly. The default model key is `elevenlabs-scribe-v2` (`fal-ai/elevenlabs/speech-to-text/scribe-v2`).

`SttProvider` has the same three operations as `TtsProvider`: submit an audio URL with the STT settings, get status and get result. A result carries the transcript and a list of words with start and end times in seconds. Each model has its own input mapper, and its own output mapper that turns the model's response into that result, so `verify_audio` never sees a model's raw format.

The check normalises the line and the transcript with the same function ([`src/text/normalise.ts`](../src/text/normalise.ts)) and requires an exact token match. Bracketed spans are dropped from the transcript only, where they are audio events, and only when closed: brackets in the line hold words to speak. Apostrophes count ("we're" is not "were"), except where the sound is the same ("it's", "its"). A line with no words never matches, and `ingest` rejects it. What the normaliser evens out: casing, accents, punctuation, curly quotes, hyphens, digits against number words (cardinals, years said in pairs, ordinals, decimals, times), currency and percent signs, and a few written abbreviations. The word diff ([`src/text/diff.ts`](../src/text/diff.ts)) is rendered as `[-missing-] {+added+} [said->heard]`.

`VERIFY_MAX_TRIES` is **2**: a mismatch makes one more take with the same settings, and a second mismatch reaches the cap. A TTS or STT job that fal reports as failed counts as a failed try. Every verdict is a `verify_decisions` row.

### `review` — human-in-the-loop at the verify cap
How it works and why: [ADR 0009](adr/0009-human-review-after-verify-cap.md). At the cap, review mode suspends with the take that has the fewest word edits (`ReviewSuspendSchema`); `pnpm review <runId>` resumes it with `ReviewResumeSchema` (`approve`, `regenerate` or `fail`, plus a note). `regenerate` runs another round of `VERIFY_MAX_TRIES` takes. In `--no-review` mode the step does not suspend and `voiceover_result` fails the run with the diff of every take. Output of the voiceover stages: `VerifiedTakeSchema`, labelled `STT-verified` or `human-verified`.

### `plan_shots` — deterministic
Output: an array of `ShotStateSchema`, one per shot. The verified take's probed length sets the video's length ([ADR 0007](adr/0007-voiceover-separate-tts.md)):
- The voiceover starts after a lead-in (`LEAD_IN_S`, 0.5 s) and is followed by a tail (`TAIL_S`, 0.5 s) of picture only. If they would push the total past 30 s, the tail is dropped first, then the lead-in.
- The total is at least `MIN_VIDEO_S` (8 s); a short line gets a longer silent tail.
- `SENTENCE_PAUSES=true` (off by default) splits that extra time equally between the line's sentences instead, with no limit on one pause. The length of the video does not change. The STT word timings say where to look, and the pause goes in the middle of a silence measured in the take (FFmpeg `silencedetect`), so it never cuts a word. A sentence end gets no pause if there is no such silence, or if a word next to it has no match in the transcript. With no pause at all, the time stays in the tail.
- A total over 15 s gets 2 shots of equal length; otherwise 1 shot.
- Each shot asks the model for the next whole second at or above its planned length; `assemble` cuts it to the planned length.
- The video prompt is the shared description, the shot prompt and fixed sentences: no dialogue, ambient sound only, no on-screen text. It never contains the line; the step checks the written part, since the fixed sentences can share words with a short line ("No.").

### `video` — Video provider
fal client, per-model mappers and config selection: [ADR 0005](adr/0005-video-provider-fal.md). Which models are used for dev and final runs: [ADR 0006](adr/0006-video-models.md). The stage calls fal only through `VideoProvider`, never the fal client directly.

`VideoProvider` has three operations: submit a shot, which returns the fal `request_id`; get the status of a `request_id`; and get the result of a finished `request_id`. A result carries the video URL and whatever size and length the model reports (the current models report none). The stage downloads the clip to `shots/shot-<k>-try-<n>.mp4`; `qc_video` probes it for the real values.

Resume rule:
- The `request_id` is written to a `generation_jobs` row immediately after submit, before polling starts.
- On resume, a shot with a `request_id` and no downloaded file is polled and fetched by that `request_id`. It is never resubmitted.
- A shot is resubmitted only if fal reports the job failed or expired: that attempt's row is marked, and the shot's loop makes a new attempt (a new row).

Audio: every clip is requested with its own sound. Why, and when it is used: [ADR 0016](adr/0016-clip-sound-under-the-voiceover.md).

Latency is recorded in `generation_jobs`, one row per attempt, so totals per shot and per run are queries.

### `qc_video` — probe
Probes the downloaded clip through the `media` module and checks: a video stream, length at least the planned length minus `DURATION_TOLERANCE_S` (0.3 s), and 9:16 within `ASPECT_TOLERANCE` (0.02). A failure regenerates that shot only, up to `VIDEO_MAX_ATTEMPTS` (3) attempts per shot, then `shot_result` fails the run with every attempt's problem. There is no VLM check ([cut corners](cut-corners.md)).

### `verify_clip_audio` — STT provider
Runs once per shot, after `qc_video` accepted a clip and before `shot_result`. What it decides and why: [ADR 0016](adr/0016-clip-sound-under-the-voiceover.md). It extracts the clip's audio to `work/shot-<k>-try-<n>.mp3` and sends that through `SttProvider`, because Scribe refuses an mp4 (HTTP 422 `unsupported_audio_format`). The file is uploaded to fal's storage inside the submit, so a resume that polls a known `request_id` uploads nothing. An upload's URL is new each time, so the idempotency key and `input_json` hold the clip's URL, and the job itself gets the upload's URL. The step normalises the transcript as `verify_audio` does; any token left sets `useSound` to false in `ShotDoneSchema`, and the log shows what was heard. Its `generation_jobs` row has the shot and the number of the accepted video attempt. It writes no `verify_decisions` row: those are verdicts on voiceover takes.

### `assemble` — FFmpeg
Where FFmpeg comes from, how media is probed, the start check and the re-encode rule: [ADR 0012](adr/0012-assembly-ffmpeg-cli.md). `assemble`, `qc_video` and `qc_final` call FFmpeg and the probe only through the `media` module ([`src/media/`](../src/media/)), never through a child process or node-av of their own.

One FFmpeg pass ([`src/media/assemble.ts`](../src/media/assemble.ts)): each shot is re-encoded, scaled and cropped to 1080×1920 at 30 fps, padded by cloning its last frame if it runs short, and cut to its planned length; the shots are joined with the concat filter; the verified take is loudness-normalised (EBU R128), split at the pauses of `plan_shots`, if there are any, with every sample kept, delayed by the lead-in and padded with silence to the end. Output `AssembledSchema`.

Under it goes the sound of every shot with `useSound` ([ADR 0016](adr/0016-clip-sound-under-the-voiceover.md)): loudness-normalised, cut to the planned length, faded over 0.2 s at both ends, and joined. `BACKGROUND_DUCK_DB` lowers it while the voice speaks, with a 0.2 s ramp on each side; at the default 0 it keeps its level. A shot without it is silent there. If no shot has it, the take is the only audio mapped. Levels: `VOICE_LUFS`, `BACKGROUND_LUFS` and `BACKGROUND_DUCK_DB`, frozen into the run's settings like the rest, so a change applies to new runs. To remix a finished video, run the same idea with `--reuse-generations`.

What `qc_final` checks, and subtitles on by default: [ADR 0013](adr/0013-final-probe-check-and-subtitles.md). Subtitle cues ([`src/text/subtitle-timing.ts`](../src/text/subtitle-timing.ts)) group the line's words into cues of at most 5 words or 26 characters, breaking at sentence ends and commas. The line's words are matched to the transcript's words with the same alignment `verify_audio` uses; a word with no timing shares the gap between its neighbours. Words after a pause are shifted by it. The ASS file goes to `work/subtitles.ass`.

### `qc_final` — probe
Output `RunOutputSchema`. Runs the checks of [ADR 0013](adr/0013-final-probe-check-and-subtitles.md) plus one more: the file is exactly the output size. Inserted pauses count as part of the take's length. Stream lengths are read from packet timestamps (an FFmpeg pass through the `media` module), because the container length hides a short audio track. `pnpm smoke` runs the same checks on a file with a cut-off voiceover and expects a failure.

## Providers and models

Each model is one spec in `src/providers/<tts|stt|video>/`: its fal endpoint, input mapper, output mapper and mock, with the model's fal OpenAPI schema saved next to it in `openapi/`. A test checks every mapper's output against that schema. Config picks a spec by key (`TTS_MODEL`, `STT_MODEL`, `VIDEO_MODEL`); `LLM_MODEL` is a Mastra model router string.

`--mock` swaps the fal transport for an offline fake that runs each model's mock: the real mappers still run. Mock jobs are recorded as `mock:<model>`, so they never mix with paid jobs. A mock TTS take is a tone with a sidecar file holding the words it "speaks", and a mock clip has a sidecar too (empty unless a test fills it); a fake upload copies the sidecar along. The mock STT "hears" any of them by reading the sidecar from the audio URL, so the STT request still carries only the URL.

## Run folder
`runs/<runId>/` holds the run's media files and saved reports. A run ID is `<UTC start time>_<8 hex>`, e.g. `2026-11-30T20-19-05-412Z_6c72a620`, so sorting the folders by name puts the latest run last.

The folder's files:

| Path | Holds |
| --- | --- |
| `audio/take-<n>.mp3` | every TTS take, numbered across review rounds |
| `shots/shot-<k>-try-<n>.mp4` | every video attempt, as downloaded |
| `work/shot-<k>-try-<n>.mp3` | the accepted clip's own audio, as sent to STT |
| `work/subtitles.ass` | the subtitle file for the burn-in |
| `final.mp4` | the result |
| `report_<UTC time>.md` | one per `generate`, `resume` or `review` that ended, e.g. `report_2026-11-30T15-43-07-130Z.md` ([Observability](#observability)) |

Downloads go to a `.part` file first and are skipped when the file is already there, so a resumed step does not download twice. `runs/.mock-fal/` holds the fake fal queue of mock runs.

## State and storage
- Workflow snapshots: a libSQL file, `runs/mastra.db` (`DB_URL` overrides it).
- Media artifacts: files in the [run folder](#run-folder).
- `generation_jobs` table: in the same libSQL file. The source of truth for every paid call (LLM, video, TTS, STT): one row per attempt. Resume reads only this table and the Mastra snapshots. Schema ([`src/db/db.ts`](../src/db/db.ts)):

  | Column | Holds |
  | --- | --- |
  | `id` | row ID (UUID) |
  | `run_id` | top-level Mastra run ID |
  | `stage` | `script`, `tts`, `verify_audio`, `video` or `verify_clip_audio` |
  | `shot_index` | 0-based shot, for `video` and `verify_clip_audio`; null otherwise |
  | `attempt` | 1-based try within the stage (and shot); for `verify_clip_audio`, the video attempt it checked |
  | `provider_kind` | `llm`, `tts`, `stt` or `video` |
  | `model` | config key or model string; `mock:<key>` for mock runs |
  | `idempotency_key` | unique: hash of run, stage, shot, attempt, model and the mapped request |
  | `content_key` | the same hash without the run, for `--reuse-generations` |
  | `request_id` | fal request ID; null for LLM calls, which are synchronous |
  | `status` | `submitting` → `submitted` → `done`, or `failed` / `expired`; `not_submitted` and `unconfirmed` when the submit itself failed |
  | `input_json`, `output_json` | the mapped request and the mapped result |
  | `error` | why an attempt failed |
  | `latency_ms` | submit (or call) to result; null if a resume finished the job, or it was reused |
  | `reused_from` | the row a reused result came from |
  | `created_at`, `updated_at` | ISO timestamps |

  `not_submitted` means no job exists: the key or the request was refused, fal answered 429, or no connection was made (for the LLM, also a 5xx). The same attempt submits again on resume, in the same row. `unconfirmed` means the reply to the submit was lost (a 5xx, a 408, a connection cut after it opened, or an unknown error), so the job may exist and be paid for. It is submitted again only with `pnpm resume --retry`, and the row keeps a note.

  `submitting` means the row was written but the provider has not confirmed the submit. A crash in that window is resubmitted on resume and may be paid twice ([cut corners](cut-corners.md)).
- `verify_decisions` table: same file. One row per verdict on a take: `run_id`, `take_attempt`, `decided_by` (`stt` or `human`), `decision` (`pass`, `mismatch`, `approve`, `regenerate` or `fail`), `diff_json`, `note`, `created_at`. The eval report reads the STT false-failure rate from it ([ADR 0009](adr/0009-human-review-after-verify-cap.md)).
- Idempotency keys include the run ID, so every run and every eval pays for its own generations. `pnpm generate --reuse-generations` (dev only) first looks for a finished job with the same content key from any earlier run and records it as a new row with `reused_from` set.
- Run summary: the saved reports in the run folder are copies for people. The database stays the only source, and no code reads a saved report. The eval report lists only run IDs and recomputes its numbers from these tables.

## Error policy

| Stage | Failure | Action | Limit |
| --- | --- | --- | --- |
| `ingest` | empty, over 1,000 characters, or over 3 sentences | fail fast; the CLI exits 2 before starting | 0 |
| `parse_line` | empty line | fail | 0 |
| `script` | schema failure, refusal, `[LINE]` or the line in the output | new attempt with the problem as feedback | 3 attempts, then fail |
| `tts`, `verify_audio`, `video`, `verify_clip_audio` | 429 or no connection on a submit, or any network error, 429 or 5xx on an upload | retry with exponential backoff in `generateOnce` | 3 retries, then fail the run; the attempt is not used up |
| `tts`, `verify_audio`, `video`, `verify_clip_audio` | network error, 429 or 5xx while polling | poll again 2 s later, on top of the fal client's own retries | 10 failed polls in a row; the next one fails the run, and the job row stays `submitted` for `pnpm resume` |
| `tts`, `verify_audio`, `video`, `verify_clip_audio` | network error, 429 or 5xx while fetching the result | retry with exponential backoff in `generateOnce` | 3 retries, then the job counts as failed |
| any paid call | wrong key, refused request, or no connection, before a job exists (a refused request: not at `verify_clip_audio`) | fail the run; the attempt is not used up | `pnpm resume` |
| `tts`, `verify_audio`, `video` | the reply to a submit is lost | fail the run; the row is `unconfirmed` | `pnpm resume --retry` |
| `tts` | fal reports the job failed or expired | counts as a failed try; the next take is made | within `VERIFY_MAX_TRIES` |
| `verify_audio` | fal reports the job failed or expired | the take stays unverified (a human can still approve it at the cap) | within `VERIFY_MAX_TRIES` |
| `tts` | take over 30 s | fail before any video | 0 |
| `verify_audio` | transcript does not match | new take, same settings | `VERIFY_MAX_TRIES` = 2, then review or fail |
| `video` | fal reports the job failed or expired | new attempt for that shot | 3 per shot, shared with `qc_video` |
| `qc_video` | short, not 9:16, no video stream | regenerate that shot only | 3 per shot, then fail |
| any paid call except `verify_clip_audio` | no result within its timeout (LLM 60 s, TTS and STT 5 min, video 15 min) | fail the run; the job row stays `submitted` | `pnpm resume` polls it again |
| `verify_clip_audio` | words heard | the clip's sound is left out | 0 |
| `verify_clip_audio` | no verdict: the job failed or expired, the request was refused, the reply was lost, a timeout, an unreadable answer, or the clip's audio could not be extracted | the clip's sound is left out; an `unconfirmed` row does not make a resume need `--retry` | 0 |
| `assemble` | FFmpeg error | fail with FFmpeg's stderr | 0 |
| `qc_final` | any check | fail with the check report, no regeneration | 0 |
| start | missing key, unknown model, FFmpeg missing or without `subtitles` | exit 2 before the run starts | 0 |

Attempt caps, lengths and timeouts are config values ([`.env.example`](../.env.example)). The fallback models are config switches, never automatic ([ADR 0006](adr/0006-video-models.md)).

## Human-in-the-loop
- Voiceover: a human reviews the take only after the verify retries run out, and never in `pnpm eval`. Escalation policy, review command and eval mode: [ADR 0009](adr/0009-human-review-after-verify-cap.md).
- Other points: none in the PoC. The production design would add approval of the script before video generation and review of shots that failed `qc_video` at their cap ([cut corners](cut-corners.md)).

## CLI
Commands and flags: [README](../README.md). `pnpm report` exits 0 for any run it can read, whatever that run's state. Exit codes of the others:

| Code | Meaning |
| --- | --- |
| 0 | done |
| 1 | the run failed (the report says why, and which command can bring it back, if any) |
| 2 | bad input or config: missing key, unknown model, FFmpeg check, bad idea or arguments |
| 3 | suspended for review (`pnpm review <runId>`) |

## Observability
- `generation_jobs`: status and latency of every paid attempt; `verify_decisions`: every verdict. Cost is not recorded.
- Traces: one span per step and pass, one per paid call, and the LLM's own spans, in `mastra_ai_spans` in the same file. `pnpm studio` shows them. They are for viewing only: what is recorded and why is in [ADR 0017](adr/0017-local-traces-with-mastra.md). Code: [`src/workflow/tracing.ts`](../src/workflow/tracing.ts), [`src/generation/call-span.ts`](../src/generation/call-span.ts). A result taken from its row (a resume, `--reuse-generations`) makes no call and has no span.
- `pnpm report <runId>`: one run as Markdown on stdout, with every stage, attempt and verdict in pipeline order. It reads `generation_jobs`, `verify_decisions` and the snapshot, never the traces, makes no paid call and needs no keys. A value that is not stored is left out. `generate`, `resume` and `review` save the same text to the [run folder](#run-folder) when they end. The time in the name is UTC and is taken just before the database is read: the file is outdated if the run was saved later than that. Earlier reports are kept. A killed command or `pnpm eval` saves none, and a report that can't be written is only a warning. In a failed 2-shot run, the snapshot may keep the `qc_video` result of one shot only. Code: [`src/report/run-report.ts`](../src/report/run-report.ts).
- Logs: one line per event on stderr (`LOG_LEVEL`, default `info`), e.g. `video shot 1 try 1: submitted request_id=…`. Mastra's own logger is silent unless `MASTRA_LOG_LEVEL` is set.
- `pnpm eval` writes the report described in [`evals/`](../evals/).
- No metrics dashboards and no alerts ([cut corners](cut-corners.md)).
