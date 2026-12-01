# AI Engineer test task: answers

One command turns a 1–3 sentence idea into an 8–30 s vertical video with a voiceover of the exact line. How to run it and which keys it needs: [README](README.md).

**Example videos:** https://github.com/KolayKovalchuk/holywater-video-generator/releases/tag/dogs-day-v3

## Part 1. Stack

| Layer | Chosen | Rejected, and why | Full record |
| --- | --- | --- | --- |
| Orchestration and state | Mastra workflows, libSQL | LangGraph.js: follows the Python-first LangGraph; Plain TS: resume, retries and review built by hand; Temporal / Inngest: too heavy for a PoC; Postgres: needs infra. | [0004](docs/adr/0004-orchestrator-mastra.md) |
| Generation platform | fal queue API | Replicate, WaveSpeedAI: harder start, fewer models and higher prices. | [0005](docs/adr/0005-video-provider-fal.md) |
| Video | Gemini Omni Flash 1.2, fallback Seedance 2.0 | Wan 3.0: #7 on LMArena and more expensive; Kling 3.0 Pro: #27 on Artificial Analysis, not on LMArena; Veo 3.1: #14 on LMArena, clips only up to 8 s. | [0006](docs/adr/0006-video-models.md) |
| Voice | Separate TTS: MiniMax Speech-02 HD | Speech from the video model: not guaranteed word for word, and a retry costs a whole shot; lip-sync: an extra model and stage; Eleven v3: can drop or repeat words; Inworld: not on fal. | [0007](docs/adr/0007-voiceover-separate-tts.md), [0008](docs/adr/0008-tts-minimax-speech-02-hd.md) |
| Word-for-word check | ElevenLabs Scribe | Whisper as the main model (now the fallback): can invent text on silence and tidy up speech; Deepgram, AssemblyAI, OpenAI: not on fal; forced alignment: a dropped word does not fail cleanly. | [0010](docs/adr/0010-stt-elevenlabs-scribe.md) |
| Script LLM | Claude Haiku 5.5, replaceable | Claude Opus 5.5, Gemini 4 Argon: about 40× the price for a small task; An LLM through fal: structured output not enforced. | [0011](docs/adr/0011-llm-claude-haiku-5-5.md), [0015](docs/adr/0015-any-router-model-as-script-llm.md) |
| Assembly | FFmpeg from npm (node-av) | System FFmpeg: every reviewer must install it; ffmpeg-static: old FFmpeg 6.0, and pnpm 10 blocks its download script; Remotion: far more than needed. | [0012](docs/adr/0012-assembly-ffmpeg-cli.md) |

I chose this stack for the PoC version. It is easy to start with and easy to change in the future, with good quality and a low price.

**Risks of this stack:**
- **Mastra changes fast, and its recovery logic changed recently.** The version is pinned, only the installed docs are used as the API reference, and a test kills a run and resumes it ([0004](docs/adr/0004-orchestrator-mastra.md)).
- **Gemini Omni Flash 1.2 is new, so its API and price may change.** Switch to Seedance 2.0 in config; it costs more than twice as much per second ([0006](docs/adr/0006-video-models.md)).
- **Speech-to-text may not notice a wrong or missing word in the voiceover, and nothing after it checks the words again.** To test this, I made a check that gives it voiceovers with a wrong or missing word: it must reject all of them. I have not run this check on real models yet ([0010](docs/adr/0010-stt-elevenlabs-scribe.md)).
- **The video model may add quiet speech to the background sound, and speech-to-text may not hear it.** To reduce this risk, the prompt asks for no voices, the background is quieter than the narrator, and I listen to the final videos myself ([0016](docs/adr/0016-clip-sound-under-the-voiceover.md)).

## Part 2. Data flow

The voiceover comes first: it is cheap to repeat, and its length sets the video's length. Video is generated only after the words are right. Diagram, schemas and error table: [architecture](docs/architecture.md).

```
idea → ingest → parse_line → script → tts ⇄ verify_audio → plan_shots → video ⇄ qc_video (per shot) → verify_clip_audio → assemble → qc_final → final.mp4
                                           ↳ tries used up: human review
```

| Stage | What it produces | Format and key fields |
| --- | --- | --- |
| `ingest`, `parse_line` | The line to speak, and the idea with the quoted line hidden from the LLM | JSON: `line`, `maskedIdea`, `quoted` |
| `script` | One description of the character and place, and a prompt for each of 2 shots | JSON: `characterAndSetting`, `shots[].prompt` |
| `tts`, `verify_audio` | The voiceover, what STT heard in it, and whether every word matches the line | MP3 + JSON: `transcript`, `words[]` with times, `match`, `diffText` |
| `plan_shots` | How long the video is, and the 1–2 shots that fill it | JSON: `totalS`, `shotCount`; per shot `prompt`, `plannedS` |
| `video`, `qc_video` | A video clip for each shot, with its measured length and size | MP4 + JSON: `file`, `info`, `ok` |
| `verify_clip_audio` | Whether the clip's own sound can be used (only if STT heard no words in it) | JSON: `useSound` |
| `assemble`, `qc_final` | The finished video with voice, background sound and subtitles, and the results of the final checks | MP4 + JSON: `finalPath`, `durationS`, `label`, `checks[]` |

**State and media.** Each stage is a Mastra step with zod input and output schemas. Snapshots and `generation_jobs` (one row per paid attempt) share one SQLite file. Media is in `runs/<runId>/`.

**Errors.**
- A bad take repeats only the audio (2 takes). A bad shot repeats only that shot (3 attempts). An invalid script is retried with the validation error as feedback (3 attempts).
- A job's `request_id` is saved before polling, so a killed run resumes by polling the job it already paid for. If the reply to a submit is lost, the job is not sent again unless a person asks for it.
- Network errors and rate limits are retried with backoff. Fallback models are a config switch, not automatic.

**Human in the loop.** A person is needed in one case only: speech-to-text rejected the voiceover on all tries (2 by default). The voiceover may still be correct, because speech-to-text can mishear a name or a number. So the run pauses, and the person listens to the recording and chooses:
- **approve**: use this voiceover and continue;
- **regenerate**: record it again, with a new set of tries;
- **fail**: stop the run.

With `--no-review` the run does not pause: it fails. All other steps run without a person on purpose, because the task asks for one command that returns a video ([ADR 0009](docs/adr/0009-human-review-after-verify-cap.md)).

## Part 3. Metrics and quality

A result is good when the run ends without a person, the line is word for word, the file passes `qc_final` (all checked by code), and a viewer accepts the video (manual).

| | Automated now | Can be automated, not built | Stays manual |
| --- | --- | --- | --- |
| **Technical** | finished runs, attempts and failures per stage, latency per attempt and per run, script valid on the first try | real cost per video, alerts | |
| **Content** | word-for-word pass, STT false-failure rate (reviews that approved the take), length, 9:16, no words in the clips' sound | does the shot match its prompt, the same character in both shots, artifacts (a VLM on frames) | story, emotion, voice delivery, "would I keep watching" |

**Eval process.** [`evals/ideas.json`](evals/ideas.json) holds 8 ideas, each aimed at one failure: names, numbers, digits, two lines, odd punctuation, no quotes, a line over 15 s. `pnpm eval` runs them unattended, and `pnpm eval:compare` puts two versions side by side, with all numbers recomputed from the database. `pnpm acceptance:stt` tests the checker itself: takes with a word removed or swapped must fail.

**Measured so far**, on 16 development runs with real models (not the eval set), to 1 December 2026:
- All 16 runs finished, one after a resume (the LLM account had no credit). Every voiceover passed on its first take (14 new, 2 reused) and every shot passed `qc_video` on its first attempt (28 new, 2 reused).
- Average latency per call: script 3.4 s, TTS 7.2 s, STT on the voiceover 2.5 s, video 37 s at 360p and 105 s at 1080p.
- Not shown: that the check catches a wrong voiceover, because no voiceover was wrong in these runs. `pnpm acceptance:stt` and `pnpm eval` are built to measure this and the harder lines, but I did not run them on real models: the development budget was used up.

**First week:** run the eval set on every change of model or prompt, add real cost per video, and add a VLM check of shots, calibrated against a person's ratings. **Later:** 50+ versioned ideas, regression runs in CI, a rating panel, dashboards and alerts.


## Part 4. PoC

| Requirement | How it is met |
| --- | --- |
| Idea of 1–3 sentences | checked before any paid call; sentences inside the quotes don't count |
| 8–30 s video | the voiceover sets the length, with at least 8 s; over 30 s fails before video is generated; `qc_final` checks the file |
| 1–2 shots in one file | 1 shot up to 15 s, 2 above that, joined by FFmpeg |
| The line word for word | no LLM picks or rewrites it. TTS gets the exact text, and STT, which never gets the line, must return the same words, ignoring case, punctuation, the spelling of numbers and apostrophes that don't change the sound |
| One command | yes; a killed run continues with `pnpm resume <runId>` |

`pnpm generate --mock` and `pnpm smoke` run the whole pipeline offline, with no keys. The 311 tests include one that kills a run and resumes it.

## Part 5. How I worked with AI

**Tools.** Claude Code wrote the code, tests and docs.

I also used GitHub Copilot, and the free Google AI search for quick, small fact checks. Before I started making the app, I did the initial research in a Claude Desktop Project that I created for this task.

**How the agent was controlled.** The first 13 decisions were written as [ADRs](docs/adr/) before the code (0014–0017 came during the build), and the build was split into [task specs](docs/tasks/) with acceptance checks. [CLAUDE.md](CLAUDE.md) holds the rules code must keep, and [project skills](.claude/skills/) the recipes for common changes. `pnpm check` (types, lint, tests, smoke) runs before every commit, and a bug fix starts with a failing test.

**Prompts and structured output.** Only `script` uses an LLM. Its answer must fit a zod schema, sent to the API as native structured output. Code then rejects anything with the line's words or `[LINE]` in it, and sends the answer back with the reason. With quotes the LLM never sees the line; without quotes the idea is the line, so it sees it and may not copy it ([ADR 0014](docs/adr/0014-llm-sees-an-idea-without-quotes.md)). Prompt: [`script.ts`](src/workflow/steps/script.ts).

**Where AI was wrong.** The full list is the [AI log](docs/ai-log.md). The most useful cases, by entry number:
- **4.** Video model advice with wrong prices and one leaderboard behind it. I had each claim checked, compared three leaderboards and chose the model myself.
- **13.** A submit could be paid for up to four times, and the code comment and a report both said it could not. The tests had replaced the client. A test of the real client now covers it.
- **14.** A cost feature built from list prices that nothing used. I had it deleted.
- **15.** A mostly silent video passed every check. I found it by listening.
- **17.** Background sound never worked with the real STT model, because its mock accepted any file.

**What I rewrote by hand.** AI wrote the first drafts, and I rewrote these parts a lot:
- **Docs and ADRs:** the wording and the decisions in the [ADRs](docs/adr/) and [cut corners](docs/cut-corners.md).
- **Script prompt:** the prompt for the script LLM in [`script.ts`](src/workflow/steps/script.ts).

In the rest of the code, when the result was wrong, I changed the decision, the rules or the tests, and Claude Code fixed the code. The main cases:
- **Video model:** the AI gave me wrong advice, with some numbers and metrics that were not real. So I looked at the top benchmark platforms and chose the best model myself.
- **LLM settings:** the AI made one key per vendor. I replaced this with one simple pair, `LLM_MODEL` and `LLM_API_KEY`.
- **Cost feature:** the AI built cost estimates that nobody asked for. I had them removed and added a rule against features that were not requested.
- **Sound:** I listened to the first video, found it was mostly silent, and asked for the clips' own sound under the voice.

**Reflection.** Writing decisions down before the code worked best: the AI had clear rules, and I could check its work against them. The biggest problems were found by watching and listening to real videos, not by tests. Next time I would make one cheap real run much earlier, and keep some budget for the STT check and the eval set.

Chat links or exports.
1. https://claude.ai/share/703594d5-4888-4fb2-bb6b-61a10eb5f4ee
2. Exported Claude Code chats are in the [`exported_chats/`](exported_chats/) folder.


## What I cut and why

The largest cuts; the full table is in [cut corners](docs/cut-corners.md).

| Cut | Why | The grown-up version |
| --- | --- | --- |
| Nobody speaks on screen, only a narrator | Neither fal nor Google promises word-for-word speech, and each failed check would regenerate a whole shot | TTS plus lip-sync on a face shot, with the original TTS track kept |
| No keyframes or reference images | Nobody speaks on screen, so no face has to match; a keyframe adds a paid model and a stage for a benefit nobody has measured | Character and location sheets per series, with image-to-video |
| No check of what the picture shows | A judge prompt that nobody has calibrated | A VLM scores frames against the prompt, and a low score regenerates the shot |
| Human review at one point, CLI only | The task asks for one command without a person | A review queue in a web UI, also before video and after its retry cap |
| No moderation of the idea | One user with their own ideas; providers filter too | A moderation stage before any paid call |
| No job queue, local files, SQLite | One command, with nothing to set up | Workers on a queue or durable engine, object storage, Postgres |
| One generation platform | One key and one flow to resume | A second platform per layer, behind the same interfaces |
