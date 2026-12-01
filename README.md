# holywater-video-generator

> **For the reviewer:** start with [REVIEWER_REPORT.md](REVIEWER_REPORT.md), the report with the answers to the test task.

A proof-of-concept video generator. It takes a 1–3 sentence idea and makes one 8–30 s vertical (9:16) video of 1–2 shots, in which a line from the idea is spoken word for word.

- The text in double quotes is the spoken line. With no quotes, the whole idea is spoken.
- The line is a TTS voiceover, checked word for word by speech-to-text before any video is generated. The shots are text-to-video, sized to the voiceover. FFmpeg joins them, mixes the verified voiceover over the clips' own sound (left out if speech-to-text hears words in it) and burns in the line as subtitles.
- Every paid call is recorded with its status and latency, and a killed run resumes without paying twice.

How it is built: [docs/architecture.md](docs/architecture.md). Why: [docs/adr/](docs/adr/). Shortcuts: [docs/cut-corners.md](docs/cut-corners.md).

## Setup

Needs Node 22.18+ and pnpm 10 (or Corepack, which ships with Node). FFmpeg comes from npm; nothing else to install.

```sh
corepack enable          # once, if pnpm is not installed
pnpm install
cp .env.example .env     # then fill in the two keys
pnpm smoke               # offline check: FFmpeg, the whole pipeline on mocks, mux, subtitles
```

Keys in `.env`:

| Key | Used for |
| --- | --- |
| `FAL_KEY` | video (Gemini Omni Flash 1.2), TTS (MiniMax Speech-02 HD) and STT (ElevenLabs Scribe), all through fal |
| `LLM_API_KEY` | the script LLM: an Anthropic key for the default Claude Haiku 5.5, or the key of the provider in `LLM_MODEL` |

Every other setting has a default; see [.env.example](.env.example). The sound levels of the mix are there too (`VOICE_LUFS`, `BACKGROUND_LUFS`, `BACKGROUND_DUCK_DB`).

## Make a video

```sh
pnpm generate 'A tired detective stares at the rain and says "We were never partners, Jack. You just never noticed."'
```

The video is written to `runs/<runId>/final.mp4`. Dev runs use 360p video; for a final video use `--resolution 1080p`, which costs several times more. What you spent is in the fal dashboard and your LLM provider's console.

Options:

| Flag | Effect |
| --- | --- |
| `--no-review` | at the verify cap, fail instead of suspending for a human review |
| `--no-subtitles` | no burned-in subtitles |
| `--resolution 1080p` | video resolution (default `VIDEO_RESOLUTION`, 360p) |
| `--reuse-generations` | dev only: reuse finished paid jobs with the same inputs from earlier runs |
| `--mock` | offline: every model is mocked; no keys, nothing is paid |

## End states

A run ends in one of three states. The exit code says which.

| Exit | State | What next |
| --- | --- | --- |
| 0 | done | the path, length and "STT-verified" or "human-verified" are printed |
| 1 | failed | the report says which stage and why, and which command can bring the run back: `pnpm resume <runId>`, the same with `--retry` when it costs money, or none |
| 2 | bad input or config | a missing key, an unknown model, an FFmpeg problem or a bad idea; nothing was paid |
| 3 | suspended for review | no take matched the line after the automatic tries: listen to the take, then `pnpm review <runId>` |

## Other commands

| Command | Does |
| --- | --- |
| `pnpm review <runId>` | shows the word diff and the take's path, then resumes with `approve`, `regenerate` or `fail` (asks, or `--decision … --note …`) |
| `pnpm resume <runId>` | restarts an interrupted run (waits up to ~15 s for the killed process's lease to expire), or re-runs a failed one from the failed step. `--retry` gives a loop that used up its tries a new set, and submits a job again whose reply was lost (it may be paid twice) |
| `pnpm report <runId>` | prints the whole flow of one run as Markdown: every stage, attempt and verdict. `generate`, `resume` and `review` save the same text to the run folder when they end; this command shows the run as it is now |
| `pnpm smoke` | offline check, also run in CI |
| `pnpm eval` | runs the eval set in [evals/ideas.json](evals/ideas.json) unattended and writes `evals/report-<label>.md` (`--label`, `--only`, `--script-only`, `--mock`) |
| `pnpm eval:compare <a.md> <b.md>` | compares two eval reports, recomputed from the database |
| `pnpm acceptance:stt` | the STT acceptance check (ADR 0010): altered takes must fail, correct takes must pass; writes `evals/stt-acceptance.md` (paid) |
| `pnpm studio` | opens Mastra Studio with the trace of every run, at <http://localhost:4111> (Observability → Traces); a viewer only, nothing can be started from it |
| `pnpm check` | typecheck, lint, tests and smoke |

## Where things are

| Path | Holds |
| --- | --- |
| `runs/<runId>/` | media: voiceover takes, shots, subtitles, `final.mp4`; and `report_<UTC time>.md`, the run as it was at that time |
| `runs/mastra.db` | workflow snapshots, `generation_jobs` (every paid attempt: status, latency), `verify_decisions` and traces |
| `src/workflow/` | the Mastra workflow and its steps |
| `src/providers/` | one spec per model: mapper, mock, fal OpenAPI schema |
| `src/media/` | the only code that runs FFmpeg |
| `docs/tasks/` | the build specs |
