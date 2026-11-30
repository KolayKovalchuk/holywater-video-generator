# Report — building the pipeline

| | |
| --- | --- |
| Date | 2026-11-30 |
| Branch and commit | `feat/pipeline-build` at `ae97029`, compared with `develop` at `64c80e9` |
| Goal | Build the video generator from the accepted ADRs: one command from an idea to a video, with resume, review, evals and an offline check |
| Result | Partly done: built and working offline, never run against a real model |
| Paid spend | None: no paid call was made |
| Work split | The author chose the architecture (ADRs 0001–0013) and answered the open design questions before the run. Claude Code wrote the code, tests and docs unattended, then reviewed its own work |

Evidence levels: **Run live** (real models), **Run offline** (mocks, stubs or tests), **Read** (from the code, not run), **Not checked**.

## 1. Summary

- The pipeline runs end to end **with mock models**, from an idea to a 1080×1920 `final.mp4`. `pnpm check` passes: typecheck, lint, 77 tests and the smoke check.
- **No real model has been called.** Voice and picture quality, STT accuracy, real cost and real latency are unknown.
- A review after the build found **16 defects that the tests miss**, all open on this commit. The two worst groups: some wrong takes pass as word for word (D1, D2), and some failed runs can never be resumed (D3, D4).
- The tests missed them because the mocks share the code's assumptions. For example, the mock STT reads back the exact words the mock TTS was given.
- Recommendation: fix D1–D4 and D6 before the first paid run. All of them reproduce offline, so fixing them costs nothing.

## 2. Goal and result

| Criterion | Result | Evidence level | Evidence |
| --- | --- | --- | --- |
| `pnpm generate "<idea>"` makes an 8–30 s mp4 with a verified line | Offline only | Run offline | Pipeline tests and smoke: 8.00 s, 1080×1920, `STT-verified`. The verification itself has holes: D1, D2 |
| `pnpm smoke` passes offline | Met | Run offline | 6 of 6 checks; also runs in CI on Ubuntu |
| A killed run finishes with `pnpm resume` without repeating paid stages | Offline only | Run offline | `test/crash-resume.test.ts`: killed while a video job is polled. Other kill points are not tested |
| A clean clone works with one install | Met on Linux | Run offline | CI on Ubuntu with a frozen lockfile. A clean clone on macOS, and Windows: not checked |

## 3. What was done

| Area | Where | What |
| --- | --- | --- |
| Workflow | [src/workflow/](../../src/workflow/) | One Mastra workflow: 10 stages and the `review` step, with zod schemas |
| Paid calls | [src/generation/](../../src/generation/) | `generateOnce`: idempotency, `request_id` stored before polling, retries, timeouts |
| State | [src/db/](../../src/db/) | `generation_jobs` and `verify_decisions` |
| Text rules | [src/text/](../../src/text/) | Line regex, masking, normaliser, word diff, leak check, subtitle timing |
| Models | [src/providers/](../../src/providers/) | 2 TTS, 2 STT and 2 video models on fal, and the LLM. Each fal model has a mapper, a mock and its saved OpenAPI schema |
| Media | [src/media/](../../src/media/) | FFmpeg as a child process, probing, one-pass assembly, subtitles |
| CLI | [src/cli/](../../src/cli/) | `generate`, `resume`, `review`, `smoke`, `eval`, `eval:compare`, `acceptance:stt` |
| Evals | [src/eval/](../../src/eval/), [ideas.json](../../evals/ideas.json) | 8 ideas, a report and a comparison computed from the database |
| Tests | [test/](../../test/) | 77 tests, some next to the code in `src/text/` |
| Docs | [docs/](../) | Architecture, error policy, 8 build specs in [tasks/](../tasks/) |

How the parts work together: [architecture.md](../architecture.md). Size: 118 files, +10,024 lines, including the saved API schemas.

Done outside the original goal: six project skills in [.claude/skills/](../../.claude/skills/) with recipes for adding a model, changing a stage, Mastra patterns, inspecting a run, paid checks and docs. An offline `--mock` mode for `generate`, `eval` and `acceptance:stt`.

Not done, because no API keys were available:
- the STT acceptance check that [ADR 0010](../adr/0010-stt-elevenlabs-scribe.md) depends on;
- a real video, and a kill and resume against the real fal queue;
- the Haiku and Sonnet comparison from [ADR 0011](../adr/0011-llm-claude-haiku-5-5.md).

## 4. How it was verified

| Check | Result | Evidence level | What it can't show |
| --- | --- | --- | --- |
| `pnpm check` on `ae97029` | Pass: 77 of 77 tests, smoke 6 of 6 | Run offline | Anything about real models |
| Crash test: SIGKILL, resume in another process | No job submitted twice | Run offline | Other kill points, real fal timing |
| Each mapper's output against the saved fal schema | Pass | Run offline | That fal accepts the request |
| The LLM's HTTP request, captured with a stubbed `fetch` | Carries the JSON schema and low effort | Run offline | That Anthropic accepts it, or the quality of the prompts |
| `pnpm acceptance:stt --mock` | The command and its report work | Run offline | Whether a real STT catches wrong words |
| Subtitles: timing tests, bright pixels in smoke | Pass | Run offline | Whether they are readable and in sync to a viewer |
| Defect probes: scripts that call the code with awkward input | 16 defects, section 7 | Run offline, two by reading | The probe scripts are not in the repo; section 7 gives the inputs |

## 5. Decisions

The choices of orchestrator, vendors, models, separate voiceover and FFmpeg were made before this run and are in [the ADRs](../adr/). Below are the choices made for or during the build, most important first. The current design is in [architecture.md](../architecture.md).

### 5.1 With no quotes, the LLM sees only `[LINE]`

- **Decided by:** AI (author to confirm).
- **Why:** it follows from [ADR 0001](../adr/0001-spoken-line-marked-by-quotes.md) (no quotes: everything is spoken) and [ADR 0011](../adr/0011-llm-claude-haiku-5-5.md) (the line never reaches the LLM).
- **Pros:** the rule has no exception.
- **Cons:** the pictures are unrelated to the idea. A user will see that as a bug.
- **Alternatives:** require quotes; or show the LLM the idea in this case only, and keep the check on its output.
- **Keep or change:** change to the second alternative, with a new ADR. STT still checks the words.

### 5.2 A failed attempt stays failed when a run is resumed

- **Decided by:** AI.
- **Why:** resume must never repeat a paid attempt silently.
- **Pros:** deterministic, and every attempt is one row.
- **Cons:** an outage or a wrong key is stored like a job that fal rejected. It causes D4 and contributes to D3.
- **Alternatives:** store errors that happened before a job existed as retryable.
- **Keep or change:** change. Keep the rule only for jobs that fal itself reports as failed.

### 5.3 Regenerate loops are nested workflows with a gate step after each

- **Decided by:** AI, within the project rule that loops use `.dountil()`.
- **Why:** every attempt is in the snapshot, and a failed shot regenerates alone.
- **Pros:** clear reports at a cap; shots are independent.
- **Cons:** more code and long step IDs. A resume re-runs the gate and not the loop (D3).
- **Alternatives:** a plain loop in one step. `generateOnce` would already make it resumable, but it changes the project rule.
- **Keep or change:** keep, and fix D3. Reconsider if the loops grow.

### 5.4 Failed runs resume with `timeTravel()`, interrupted ones with `restart()`

- **Decided by:** AI.
- **Why:** `restart()` is for runs whose process died; a failed run needs another way back in.
- **Pros:** both are Mastra features, and finished steps are not repeated.
- **Cons:** two code paths. The failed step is found by its ID format, so a Mastra upgrade can break it.
- **Alternatives:** start a new run that reuses the old run's jobs.
- **Keep or change:** keep while the Mastra version is pinned.

### 5.5 The LLM always writes two shots

- **Decided by:** AI (author to confirm).
- **Why:** the number of shots depends on the voiceover's length, known only after TTS.
- **Pros:** one LLM call, before anything else is paid for.
- **Cons:** a 1-shot video throws shot 2 away.
- **Alternatives:** run `script` after `verify_audio`, with the length known.
- **Keep or change:** look at real 1-shot videos first. Change if they feel unfinished.

### 5.6 Our own normaliser turns number words into digits

- **Decided by:** AI. The need for one comes from [ADR 0010](../adr/0010-stt-elevenlabs-scribe.md).
- **Why:** STT may write "25" where the line says "twenty-five".
- **Pros:** no dependency. Each token keeps its source word, which subtitle timing needs.
- **Cons:** it errs both ways: it accepts wrong words (D1, D2) and rejects right ones (D8).
- **Alternatives:** a second check by sound, with a pronunciation dictionary; or two STT models that must agree.
- **Keep or change:** keep, fix D1 and D2, and extend it from real transcripts.

### 5.7 A fake fal queue on disk

- **Decided by:** AI.
- **Why:** crash-resume can only be tested if a job outlives the process that submitted it.
- **Pros:** the real mappers, polling and retries run in tests. It also powers `--mock` and CI.
- **Cons:** it encodes assumptions about fal that nothing has checked.
- **Alternatives:** mocked functions, or recorded real responses.
- **Keep or change:** keep, and compare it with the first real run.

### 5.8 Two tries before human review

- **Decided by:** Author.
- **Why:** [ADR 0009](../adr/0009-human-review-after-verify-cap.md) left the number open.
- **Pros:** cheap, and a person is reached quickly.
- **Cons:** both tries use the same settings, so a name that STT misspells is likely to fail twice.
- **Alternatives:** more tries, or a second try with another speed or voice.
- **Keep or change:** tune it when the real false-failure rate is known.

### 5.9 The run ID is part of the idempotency key

- **Decided by:** Author.
- **Why:** eval runs must generate, not reuse.
- **Pros:** comparisons between versions are honest.
- **Cons:** running an idea again pays again.
- **Alternatives:** keys by content only.
- **Keep or change:** keep. `--reuse-generations` covers development.

### 5.10 Short lead-in and a silent tail

- **Decided by:** Author (0.5 s at each end set by AI).
- **Why:** a video is at least 8 s even when the line is 2 s.
- **Pros:** simple, and the first word is not clipped.
- **Cons:** a 2 s line leaves about 5.5 s of silence at the end.
- **Alternatives:** music or ambient sound.
- **Keep or change:** change if time allows: see section 11.

### 5.11 Smaller choices

| Choice | Decided by | For | Against |
| --- | --- | --- | --- |
| Several quoted parts are joined and spoken in order | AI (author to confirm) | Nothing quoted is lost | Two characters' lines become one narrator's speech |
| One FFmpeg pass for assembly | AI | One encode, so no extra quality loss | Single-pass loudness is less exact; a 360p clip is upscaled, so `qc_final` can't tell dev from final quality |
| Run settings are frozen at start | AI | A run never mixes models or voices | A bad setting can't be fixed on resume. Shot concurrency is stored but the current config is used |
| A take whose STT job failed can still be approved by a person | AI | An STT outage doesn't waste a good take | Subtitles have no timings then: every word gets 0.4 s |
| Exit codes 0, 1, 2, 3 | Author | Scripts can tell the end states apart | Code 3 is our own convention |
| State in `runs/mastra.db` | Author | One folder holds everything | Deleting `runs/` deletes the cost history |
| `submitting` status, `content_key` and `reused_from` columns | AI, added to the schema the author approved | A possible double payment after a crash is visible in the data | Larger schema |
| Scribe **v2** endpoint; voice `Wise_Woman` | AI | Both are config | The voice was not chosen by ear |
| Node runs TypeScript with no build step | AI | One command after a clone | Needs Node 22.18+, and only erasable syntax |

## 6. Problems during the run

- Mistakes found and fixed while building: [AI log](../ai-log.md), entries 8–11.
- The run tried to push to `develop`. The author stopped it, and the work moved to a feature branch. The rule is now in [CLAUDE.md](../../CLAUDE.md).
- The build commits were split by file after the work was done. Commits before the docs and skills commits may not build on their own, so `git bisect` is unreliable across them.

## 7. Known defects and limits

All are open on `ae97029`. "Run offline" means the behaviour was reproduced on this commit.

| ID | Severity | Defect, with input and result | Evidence level | Suggested fix | Status |
| --- | --- | --- | --- | --- | --- |
| D1 | High | Apostrophes are deleted before comparing, so different words are equal. Line "We're here now", heard "Were here now": match. The same for "I'll" / "Ill" and "She'll" / "Shell" | Run offline | Keep apostrophes when comparing | Open |
| D2 | High | Bracketed text in the line is dropped, so it is never checked. Line "I (never) loved you", heard "I loved you": match. Line "Wait ( do not go", heard "Wait": match. Line "(I hate you)", heard nothing: match | Run offline | Drop brackets only on the STT side. Reject a line with no words at `ingest` | Open |
| D3 | High | A run that failed at a cap fails again on every resume, even when the models work: script, `--no-review` voiceover, shots, and a review "fail". The gate re-runs, not the loop. The CLI still suggests `pnpm resume` | Run offline | Give the loop a new budget on an explicit retry, and drop the hint where it can't help | Open |
| D4 | High | A wrong `FAL_KEY` or a network outage at submit uses up attempts. A start and one resume with a bad key, then a resume with a good key: failed for good. Preflight checks that the key exists, not that it works | Run offline | Store these errors as retryable | Open |
| D5 | Medium | Words of the line can reach the LLM when the idea repeats them with other punctuation. `"Stop now!" You must stop, now.`: the LLM saw "stop, now" (its output was then rejected). `"Run now!" and "Hide here." … run, now please`: they also passed the output checks, which look only for the joined line | Run offline | Mask and check each part after normalising, at `ingest` | Open |
| D6 | Medium | If fal accepts a submit but the reply is lost, the retry submits again: 2 jobs, 1 row | Run offline | On an ambiguous error, stop and leave the row `submitting` | Open |
| D7 | Medium | A one-word line can make `script` fail. Line "Run.", prompt "She starts to run": rejected, and the LLM doesn't know which word to avoid | Run offline | Skip the output check for lines of 1–2 words. This relaxes a project rule | Open |
| D8 | Medium | Right words are rejected for their spelling: "Saint" / "St.", "cannot" / "can not", "a hundred" / "one hundred", "one two three" / "123", "12:05" / "twelve oh five". How often it happens depends on how the real STT writes them | Run offline | Extend from real transcripts | Open |
| D9 | Medium | If a finished job's file link no longer works, resume fails every time. The STT step and reused jobs depend on the same links. How long fal keeps files: not checked | Run offline | Treat a missing file as an expired job | Open |
| D10 | Medium | No spending limit per run. Worst case in section 8 | Read | A maximum cost, checked before every submit | Open |
| D11 | Low | The eval metric "script valid on the first try" is true when try 1 was rejected for containing the line | Run offline | Count the check, not only the job | Open |
| D12 | Low | Reviews in mock runs count in the STT false-failure rate | Run offline | Record the mode with the decision | Open |
| D13 | Low | One LLM attempt can make 9 HTTP calls (two retry layers, 3 × 3), recorded as one row | Run offline | One retry layer | Open |
| D14 | Low | The LLM temperature is set in code but not sent | Run offline | Remove it | Open |
| D15 | Low | No font is bundled. Subtitles depend on the machine's fonts and may be missing in a bare container | Read | Bundle one font | Open |
| D16 | Low | `pnpm acceptance:stt` exits 0 when correct takes are rejected, and has no apostrophe or bracket cases, so it would miss D1 and D2 | Read | Add the cases and a failing exit | Open |

A limit to accept: words that sound the same ("it's" and "its") can't be told apart by any STT. For them, "word for word" can only mean the same sounds.

Defects from earlier reports: none, this is the first report.

## 8. Cost and latency

Nothing was paid, so there is no measured cost or latency. List-price estimates for the main video model (prices: [ADR 0006](../adr/0006-video-models.md)), video only. Voice, STT and LLM add cents.

| Case | 360p | 1080p |
| --- | --- | --- |
| 8 s, no retries | $0.22 | $0.98 |
| 30 s (2 × 15 s), no retries | $0.82 | $3.69 |
| 30 s, every shot needs all 3 tries | $2.46 | **$11.06** |

The last row is large against a $20–30 budget, and nothing stops it (D10).

## 9. Corrections

| Claim | Where | What is true | Fixed? |
| --- | --- | --- | --- |
| `pnpm resume` re-runs a failed run from the failed step | README, architecture.md, the CLI's output | It does, but a run that failed at a cap fails again (D3) | No |
| A 360p video costs about $0.25–0.50 | README | $0.22 to $0.82 without retries | No |
| A double payment is possible only after a crash while submitting | cut-corners.md | Also after a lost reply (D6) | No |
| The run's settings, caps included, are frozen at start | architecture.md | All but shot concurrency, which is read from the current config | No |
| The line never reaches the LLM, and can't leak into a video prompt | ADR 0011, the message of commit `cf280a8` | True for the tested ideas. D5 has two exceptions, and in one the words of a quoted part got into the script | No |

## 10. What could change

| Change | Gain | Cost |
| --- | --- | --- |
| Run `script` after the voiceover is verified | Right number of shots, pace fitted to the real length | Reorders two stages |
| Show the LLM an unquoted idea | Pictures match the idea | A new ADR, and an exception to one rule |
| Vary the second voiceover try | A retry that can give a different result | Small |
| Accept a take only if two STT models agree | Fewer false passes | Double the STT cost (cents), more false failures |
| Switch to the fallback model automatically after repeated failures | Fewer failed runs | Two looks in one video. [ADR 0006](../adr/0006-video-models.md) chose a manual switch |

## 11. What could be added

Effort: S is a small change, M a new module or provider, L a new stage or service. Features already listed as full versions in [cut corners](../cut-corners.md) are not repeated.

| Feature | Value | Effort |
| --- | --- | --- |
| A maximum cost per run | Protects the budget (D10) | S |
| `--dry-run`: line, masked idea, estimated cost | A safe look before paying | S |
| `pnpm report <runId>` and `pnpm runs` | See what a run did and cost without reading the database | S |
| Bundled font, subtitle style in config | The same look on every machine (D15) | S |
| Music or ambient sound, lowered under the voice | Fills the silent tail | M |
| Word-by-word subtitle highlight | Looks native for vertical video; the timings exist | M |
| A scored comparison of prompts in the eval report | Measures prompt quality, not only valid JSON | M |
| Several takes of a shot, pick the best | Better pictures | M, and a multiple of the video cost |

## 12. Next steps and open decisions

1. Fix D1–D4 and D6, each with a test that fails first. Then D10.
2. Add the missing cases to the STT acceptance check (D16), and correct the docs in section 9.
3. Run `pnpm acceptance:stt` live (about $0.05, estimate).
4. Make one real 360p video and watch it: voice, subtitle timing, pictures.
5. Kill and resume one real run.
6. Run the eval set at 360p (about $2, estimate), and extend the normaliser from its transcripts.
7. Make the final videos at 1080p.

| Open decision | Options | Recommendation |
| --- | --- | --- |
| Ideas without quotes | Generic scene; require quotes; show the LLM the idea | Show the LLM the idea, with a new ADR |
| Several quoted parts | Join; first only; reject | Join, until a real idea shows it is confusing |
| One-word lines | Keep the strict check; skip it for 1–2 words | Skip it for 1–2 words |
