# CLAUDE.md

A proof-of-concept video generator. It takes a 1–3 sentence idea and makes one 8–30 s vertical (9:16) video of 1–2 shots, in which a line from the idea is spoken word for word. It runs with one command after a clean clone. The PoC is a solo take-home test task with a $20–30 development budget for paid generations. Size every risk, cost and abstraction to that, not to a production rollout.

## Where things are written down

| File | Holds |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | How the pipeline is built now: stages, schemas, stores, error policy. Changes with the design. |
| [docs/adr/](docs/adr/) | Why each choice was made, its alternatives, prices and model limits. |
| [docs/cut-corners.md](docs/cut-corners.md) | Deliberate shortcuts and their full versions. |
| [docs/ai-log.md](docs/ai-log.md) | Where AI help was wrong and what was changed. |
| [docs/reports/](docs/reports/) | One report per long run, a snapshot of one commit, written from [TEMPLATE.md](docs/reports/TEMPLATE.md). |

Before writing code for a stage, read its section in `architecture.md` and the ADRs it links. If code and docs disagree, stop and ask. Don't silently follow either one.

## Scope

- Build only what the task or an ADR's Decision asks for. Context, prices, rankings and alternatives are reasons, not requirements.
- Every new config key, DB column, provider method or report field must name the stage or requirement that uses it. If there is none, don't add it: ask.
- Don't present a guess as a measurement. If the app can't get the real value, leave it out.
- Ask before creating an ADR or superseding one. Supersede only when the choice itself changed. Removing a feature is not by itself a reason for an ADR.

## Rules for editing docs

- One home per fact. Link the doc that holds a fact instead of restating it. Check before adding a fact that no other doc already holds it. This file follows the same rule: it lists the rules code must keep, and the reasons stay in the ADRs.
- Accepted ADRs are never edited, except their Status line. To change a decision, write a new ADR with "Supersedes NNNN" (or "Supersedes the <part> of NNNN; the rest stands"), set the old one to "Superseded by MMMM" (or "Partly superseded by MMMM"), and repoint the links in `architecture.md`.
- ADR format: `# NNNN — <decision>`, then `Status`, `Date`, and `## Context`, `## Decision`, `## Alternatives`, `## Consequences`. The last consequence is a `Full Version:` line. A choice that is hard to undo or that shapes the code gets an ADR.
- `architecture.md` has no list of ADRs. Each ADR is linked from the section it affects.
- Cut corners: every row has a short Why and Full version, and an ADR link if there is one. With an ADR, both are a summary of it and add no reason that it does not give. This is the one exception to "one home per fact". Rows are grouped by topic and sorted by impact, then effort, largest first.
- AI log: numbered entries, newest last, in the form **what happened → how it was found → what I did**.
- No references to anything outside the repo: no plan phases, task-spec IDs or "doc not in the repo". Say what is checked or done, not which plan step does it.
- Risks are framed for a solo test task. A production-only concern gets at most one short clause or the `Full Version:` line, never a risk with mitigations.
- Plain, short sentences. Prices appear only in ADRs, marked as list prices with the month.

## Pipeline

One Mastra workflow, one step per stage, each step with zod input and output schemas ([ADR 0004](docs/adr/0004-orchestrator-mastra.md)). The stages are listed here in the order `architecture.md` gives them:

| Stage | Does | Key ADRs |
| --- | --- | --- |
| `ingest` | Checks the idea (1–3 sentences), creates the run folder | |
| `parse_line` | Finds the line by regex, masks it as `[LINE]` | [0001](docs/adr/0001-spoken-line-marked-by-quotes.md), [0003](docs/adr/0003-english-only.md) |
| `script` | LLM writes the visual prompt for each shot, with one shared description of character and setting | [0011](docs/adr/0011-llm-claude-haiku-5-5.md), [0014](docs/adr/0014-llm-sees-an-idea-without-quotes.md), [0015](docs/adr/0015-any-router-model-as-script-llm.md) |
| `tts` | Narrator voiceover of the exact line | [0007](docs/adr/0007-voiceover-separate-tts.md), [0008](docs/adr/0008-tts-minimax-speech-02-hd.md) |
| `verify_audio` | STT on the take, normalised transcript must match the line exactly; regenerate audio up to N tries, then human review (`review` step) | [0009](docs/adr/0009-human-review-after-verify-cap.md), [0010](docs/adr/0010-stt-elevenlabs-scribe.md) |
| `plan_shots` | Sizes the video to the verified voiceover: 1–2 shots | [0007](docs/adr/0007-voiceover-separate-tts.md) |
| `video` | Text-to-video per shot, nested per-shot workflow via `.foreach()` | [0005](docs/adr/0005-video-provider-fal.md), [0006](docs/adr/0006-video-models.md) |
| `qc_video` | Probe each shot: length, 9:16, streams | [0012](docs/adr/0012-assembly-ffmpeg-cli.md) |
| `verify_clip_audio` | STT on each accepted clip's own audio: any word, or no verdict, leaves that clip's sound out | [0016](docs/adr/0016-clip-sound-under-the-voiceover.md) |
| `assemble` | Re-encode and join shots, mix the verified take over the clips' own sound, burn in subtitles | [0012](docs/adr/0012-assembly-ffmpeg-cli.md), [0013](docs/adr/0013-final-probe-check-and-subtitles.md), [0016](docs/adr/0016-clip-sound-under-the-voiceover.md) |
| `qc_final` | Probe the final file only | [0013](docs/adr/0013-final-probe-check-and-subtitles.md) |

Fixed facts the stages depend on:
- The line is the text in double quotes, else the whole input, found by one regex ([ADR 0001](docs/adr/0001-spoken-line-marked-by-quotes.md)). English only ([ADR 0003](docs/adr/0003-english-only.md)).
- The verified voiceover's length sets the video's length: the shots cover it, and the total is at least 8 s. A voiceover over 30 s fails the run before any video is generated.
- A clip is at most 15 s, so a video over 15 s needs 2 shots.
- A run ends in one of three states: done, failed, or suspended for review.

## Rules code must keep

The word-for-word guarantee:
- No LLM picks or rewrites the line.
- `script` replaces a quoted line with `[LINE]` before the LLM call. With no quotes the whole idea is the line, and the LLM sees it ([ADR 0014](docs/adr/0014-llm-sees-an-idea-without-quotes.md)). In both cases `script` fails the attempt if the output contains the line's text.
- Video prompts never contain the line, and ask for no dialogue and for ambient sound only.
- `assemble` uses a clip's own sound only if `verify_clip_audio` got an STT answer with no words in it. No verdict means no sound. It never regenerates a clip, and with no sound to use, the voiceover is the only audio input.
- Sound levels are config (`VOICE_LUFS`, `BACKGROUND_LUFS`, `BACKGROUND_DUCK_DB`).
- The STT request never contains the line: no prompt, context or keyword list. Language is set to English, audio-event tags are off, and the normaliser drops any non-word token.
- Subtitle text comes from the input line, never the transcript. Timing comes from the verified take's STT word timings, matched with the same word diff `verify_audio` uses.
- A take approved by a human is labelled "human-verified", never "STT-verified".

Providers and paid calls:
- Stages call models only through `LlmProvider`, `TtsProvider`, `SttProvider` and `VideoProvider`. Never call the fal client, a vendor SDK or a Mastra agent from a stage.
- Each model has its own input mapper (and, for STT, output mapper). Provider options live in the mapper, not the stage.
- Model IDs, voice settings and STT settings are config, not code.
- For queued fal jobs, write the `request_id` to `generation_jobs` right after submit and before polling. On resume, poll and fetch by that `request_id`. Resubmit only if fal reports the job failed or expired.
- A submit whose reply was lost (`unconfirmed`) is never sent again without `pnpm resume --retry`. An error before a job exists (`not_submitted`) uses up no attempt. An unknown submit error counts as a lost reply.
- Attempt numbers only count up, also across retries: they are part of the idempotency keys.
- Paid calls go through one `generateOnce` wrapper (timeouts, backoff, job-id persistence, idempotency key).

State:
- `generation_jobs`, in the same libSQL file as the Mastra snapshots, is the only store for job state and latency: one row per attempt, LLM calls included. It holds no prices or cost estimates. Don't add a second copy, such as a `manifest.json`. The one exception is `runs/<runId>/report_<UTC time>.md`: a view for people, always built from the database. No code reads it, and writing it never fails a run.
- Resume reads only `generation_jobs` and the Mastra snapshots.
- Traces are for viewing only. No code reads them, and tracing never fails a run ([ADR 0017](docs/adr/0017-local-traces-with-mastra.md)).
- Every paid call in a step passes the step's span to `generateOnce`. Commands open a runtime through `openRuntime`, so that `runCli` saves the last spans.
- Media files and saved reports live in `runs/<runId>/`.

Workflow:
- Regenerate loops use `.dountil()`. A per-shot workflow throws only after its own tries run out, because a throwing step fails a whole `.parallel()` block.
- No long synchronous CPU work in a step, or the run lease can be lost. FFmpeg runs as a child process.

Media:
- FFmpeg and probing are called only through the `media` module. The probe result is mapped to our own zod schema.
- Clips are always re-encoded, never stream-copied.
- `qc_final` makes no paid call and regenerates nothing. A failed check fails the run with a report. Duration tolerance is config.

Human review:
- A human reviews the voiceover only after the verify cap. Below the cap the loop is fully automatic.
- `pnpm eval` never suspends: it always runs as `--no-review`.

## Stack

- TypeScript, pnpm 10, Node 22.18+ (needed by node-av's native add-on). The pnpm version is pinned in `package.json` (`packageManager`). Without a global pnpm, run it through Corepack: `corepack pnpm <command>`.
- Node runs the `.ts` files directly (type stripping), with no build step: only erasable syntax, and imports end in `.ts`.
- `@mastra/core` 1.86.0 and `@mastra/libsql` (SQLite file) for workflow state ([ADR 0004](docs/adr/0004-orchestrator-mastra.md)).
- `@libsql/client` for the `generation_jobs` table, in the same file as the snapshots. It is the same version `@mastra/libsql` uses: keep a single copy in the lockfile.
- `@fal-ai/client` queue API for video, TTS and STT ([ADR 0005](docs/adr/0005-video-provider-fal.md)).
- `@mastra/observability` for traces, with `MastraStorageExporter` only. Don't add another exporter, metrics or DuckDB ([ADR 0017](docs/adr/0017-local-traces-with-mastra.md)).
- LLM through Mastra's model router, which gets `LLM_API_KEY` explicitly. Don't add an AI SDK provider package ([ADR 0015](docs/adr/0015-any-router-model-as-script-llm.md)).
- `node-av` and `@seydx/node-av-ffmpeg`, both pinned to 7.1.0 (FFmpeg 8.1.3). The FFmpeg CLI package is an optional peer of node-av, so it is a direct dependency. `node-av` is the only entry in `onlyBuiltDependencies` in `pnpm-workspace.yaml` ([ADR 0012](docs/adr/0012-assembly-ffmpeg-cli.md)).
- zod for every stage schema and the probe result.
- Dev: TypeScript, `@types/node` 22 (the lowest supported Node), Vitest, Biome (lint and format), `mastra` (only for `pnpm studio`).

Models, with the fallback after the slash. Model IDs, prices and limits are in each ADR:
- LLM: Claude Haiku 5.5 by default ([ADR 0011](docs/adr/0011-llm-claude-haiku-5-5.md)), or any model of Mastra's router ([ADR 0015](docs/adr/0015-any-router-model-as-script-llm.md)).
- Video: Gemini Omni Flash 1.2, 360p for dev and evals, 1080p for the final videos / Seedance 2.0 ([ADR 0006](docs/adr/0006-video-models.md)).
- TTS: MiniMax Speech-02 HD / Eleven Multilingual v2 ([ADR 0008](docs/adr/0008-tts-minimax-speech-02-hd.md)).
- STT: ElevenLabs Scribe / Whisper large-v3 ([ADR 0010](docs/adr/0010-stt-elevenlabs-scribe.md)).

Config: every key and default is in [.env.example](.env.example) and validated in `src/config/config.ts`. The keys are `FAL_KEY` and `LLM_API_KEY`, the key of the `LLM_MODEL` provider.

## Commands

- `pnpm generate "<idea>"` — one run, from idea to video file. `--no-review` fails at the verify cap instead of suspending. `--no-subtitles` turns off burn-in. `--resolution 1080p` for final videos. `--mock` runs offline with every model mocked. `--reuse-generations` (dev only) reuses finished paid jobs from earlier runs.
- `pnpm review <runId>` — shows the word diff and the take's path, then resumes with `approve`, `regenerate` or `fail` and an optional note.
- `pnpm resume <runId>` — restarts an interrupted run, or re-runs a failed one from the failed step. `--retry` gives a loop that used up its tries a new set, and resubmits an `unconfirmed` job. It waits up to ~15 s for the run lease to expire, and explains why.
- `pnpm report <runId>` — prints one run's whole flow as Markdown from the database. Read-only, and works for a run in any state. `generate`, `resume` and `review` save the same text as `report_<UTC time>.md` when they end.
- `pnpm eval` — runs the eval set (6–8 ideas) unattended.
- `pnpm smoke` — offline check: FFmpeg runs and has the `subtitles` filter, makes test media, runs `assemble` and `qc_final`, burns a test subtitle and checks the mix. CI runs it with no FFmpeg setup step.
- `pnpm eval:compare <a.md> <b.md>` — compares two eval reports, recomputed from the database.
- `pnpm acceptance:stt` — the STT acceptance check (paid, cents).
- `pnpm studio` — Mastra Studio on the stored traces, at localhost:4111. It serves no workflows, so nothing can be started from it.
- `pnpm check` — typecheck, lint, tests and smoke. Run it before every commit.

`pnpm generate` and `pnpm smoke` check at start that the FFmpeg binary runs and has the `subtitles` filter.

## Tests

- Unit tests mock the provider interfaces, with no network. Each model gets one mock next to its mapper.
- A test kills a run mid-step and resumes it. Write it before building any stage on the workflow.
- Tests assert that a quoted line never reaches the LLM (nor its trace spans), that no line reaches a video prompt, that no line appears in an STT request, and that the sound of a clip with words never reaches the final video.
- Normaliser cases: digits against words ("25" and "twenty-five"), casing, punctuation, names, apostrophes, brackets.
- A bug fix starts with a test that fails on the old code.
- An acceptance check runs TTS on a test line with one word removed or swapped and checks it against the original. Any pass blocks the STT choice. The STT fallback is tested the same way.

## Open decisions

None open now. The verify cap, the exit codes, the libSQL path, the `generation_jobs` schema, the run folder layout, the error policy and the other human-in-the-loop points are settled in `architecture.md`. When a new design question comes up, ask before choosing, and record the answer in `architecture.md`, or in an ADR if it is hard to undo.

## Skills

Project skills in `.claude/skills/` hold the step-by-step recipes for common changes: adding a model adapter, adding or changing a stage, Mastra workflow patterns verified on the installed version, inspecting a run, running evals and paid checks, and the doc rules.

## Mastra API reference

Mastra changes its API fast. Use only the docs that ship with the installed package as the API reference:

- `node_modules/@mastra/core/dist/docs/SKILL.md`: an index of the reference docs in `references/`, for the installed version. Start there, then read the reference files the task needs. Workflows are under `docs-workflows-*` and `reference-workflows-*`.
- `node_modules/@mastra/libsql/dist/docs/SKILL.md`: the same for `@mastra/libsql`, including workflow snapshots.
- Other Mastra packages: `node_modules/@mastra/<package>/dist/docs/`, if the package ships them.

Don't write Mastra code from memory, old examples, blog posts or the latest online docs. If another source (a skill, an MCP docs server, a web page) disagrees with the installed docs, the installed docs win. If the installed docs don't cover something, say so instead of guessing.

## Git

- Work on a feature branch (`feat/<topic>`). Pull requests go to `develop`. Never push to `develop` or `master` directly; the owner merges `develop` to `master`.
- Commit messages use a type prefix, for example `docs: ...` or `feat: ...`.
