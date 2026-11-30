# Report — fixing defects D1–D6

| | |
| --- | --- |
| Date | 2026-11-30 |
| Branch and commit | `feat/pipeline-build` at `a7aaf75`, compared with `6c4b754` (the code of `ae97029` plus the first report) |
| Goal | Fix D1–D6 from the [first report](01-2026-11-30-pipeline-build.md), each with tests |
| Result | Done offline. One part of D4 is left: the keys are still not tried out before a run |
| Paid spend | None: no paid call was made |
| Work split | The author chose which defects to fix. Claude Code designed and wrote the fixes, the tests and this report |

Evidence levels: **Run live** (real models), **Run offline** (mocks, stubs or tests), **Read** (from the code, not run), **Not checked**.

## 1. Summary

- D1–D6 are fixed, with the limits in sections 2 and 7. `pnpm check` passes with 182 tests (77 before).
- **The word-for-word check still has two holes, outside D1–D6 and not fixed:** spoken symbols (D19: "2 + 2" heard "2 2" matches) and accents that change the word (D20: "résumé" heard "resume" matches).
- Two more defects turned up during the work and are fixed: a line like "No." always failed after the voiceover was paid for (D17), and a loop that failed partway resumed from an older state (D18).
- `pnpm resume` has a new flag, `--retry`. It is needed whenever going on costs money the user has not agreed to: new attempts after a cap, or submitting again a job that may already exist.
- Still nothing has run against a real model. Recommendation: fix D19 and D20, add a spending limit (D10), then make the first paid run.

## 2. Goal and result

| Criterion | Result | Evidence level | Evidence |
| --- | --- | --- | --- |
| D1: apostrophes count | Met | Run offline | [test/verbatim.test.ts](../../test/verbatim.test.ts) |
| D2: bracketed words of the line are checked | Met | Run offline | [test/verbatim.test.ts](../../test/verbatim.test.ts) |
| D3: a run that failed at a cap can be brought back | Met | Run offline | [test/resume-failed.test.ts](../../test/resume-failed.test.ts), [test/crash-resume.test.ts](../../test/crash-resume.test.ts) |
| D4: a wrong key or an outage uses up no attempt | Met, for fal and the LLM. The check of the keys at start is not done | Run offline | [test/resume-failed.test.ts](../../test/resume-failed.test.ts), [test/mastra-llm.test.ts](../../test/mastra-llm.test.ts) |
| D5: no part of the line reaches the LLM or a video prompt | Met | Run offline | [test/line-leak.test.ts](../../test/line-leak.test.ts) |
| D6: a lost reply is never paid for twice unasked | Met | Run offline | [test/generate-once.test.ts](../../test/generate-once.test.ts), [test/providers.test.ts](../../test/providers.test.ts) |
| Each fix has a test that fails on the old code | Met | Run offline | Section 4 |

## 3. What was done

| Area | Where | What |
| --- | --- | --- |
| Verbatim check (D1, D2) | [src/text/normalise.ts](../../src/text/normalise.ts), [diff.ts](../../src/text/diff.ts) | Apostrophes are kept, except where the sound is the same. Brackets are dropped from the transcript only, and only when closed. A line with no words never matches, and `ingest` rejects it |
| Masking and leak check (D5, D17) | [src/text/leak.ts](../../src/text/leak.ts), [line.ts](../../src/text/line.ts) | Each quoted part is masked by its normalised words. The output checks look at each part, and only at text the LLM wrote |
| Retry after a cap (D3, D18) | [src/workflow/runs.ts](../../src/workflow/runs.ts) | `--retry` re-enters the loop with a new set of tries. A loop that failed partway continues from its current round. Each failed outcome says what can help: `resume`, `retry` or `none` |
| Submit errors (D4, D6) | [src/generation/generate-once.ts](../../src/generation/generate-once.ts), [real-transport.ts](../../src/providers/fal/real-transport.ts), [mastra-llm.ts](../../src/providers/llm/mastra-llm.ts) | Two new job states: `not_submitted` (no job exists) and `unconfirmed` (it may exist) |
| CLI | [src/cli/resume.ts](../../src/cli/resume.ts), [common.ts](../../src/cli/common.ts) | `--retry`, and a hint that matches the failure |
| Mocks | [src/providers/fal/mock-media.ts](../../src/providers/fal/mock-media.ts) | A mock voice speaks the words in brackets, not the brackets |
| Docs and skills | [architecture.md](../architecture.md), [CLAUDE.md](../../CLAUDE.md), [README](../../README.md), [cut-corners.md](../cut-corners.md), [tasks/01](../tasks/01-core-runner.md), two skills | The new behaviour, and three Mastra facts found by spikes |

How it works now: [architecture.md](../architecture.md), "Orchestration", "State and storage" and "Error policy".

Done outside the original goal: D17 and D18, because the fixes touched the same code.

Not done: a check at start that the keys work. It needs a free authenticated call, and whether fal has one is not checked. With D4 fixed, a wrong `FAL_KEY` costs one LLM call (about a tenth of a cent, estimate) and no attempt.

## 4. How it was verified

| Check | Result | Evidence level | What it can't show |
| --- | --- | --- | --- |
| The new tests on the old code, before the fixes | 72 tests failed, and one file could not load because it uses the new error types | Run offline | – |
| `pnpm check` after the fixes | Pass: 182 of 182 tests, smoke 6 of 6 | Run offline | Anything about real models |
| The whole test suite, repeated | 4 runs in a row passed | Run offline | Rare timing problems |
| Undoing the fixes one line at a time (42 changes) in a copy of the repo | A test fails for 39. The other 3 change nothing observable: two second-layer guards behind a check that already stops the case, and one condition that is always true there | Run offline | Mistakes that no one thought to make. The first 28 ran before the D18 fix |
| Every word of 16 lines dropped, then swapped, 166 words each | No swap passes. 6 drops pass: a dash, which is not spoken, and the cases of D19 and D21 | Run offline | Words outside these lines |
| Failure combinations: a lost reply on one of two shots, after a retry, and in a review round; `--retry` on a done and on a suspended run | Found D18. After its fix all end correctly, with no unasked submit | Run offline | Combinations not tried |
| A run killed in the middle of a `--retry` (voiceover and video), resumed in another process | The waiting job is polled, not submitted again | Run offline | Other kill points, the script stage, real fal timing |
| The commands `generate`, `resume`, `eval` and `acceptance:stt` in mock mode | Right exit codes and hints; 8 of 8 eval ideas finish | Run offline | – |
| fal's client, for submits it repeats itself | It repeats only when no connection was made, to fal's backup domain | Read | – |

## 5. Decisions

### 5.1 Money needs consent: one `--retry` flag for both cases

- **Decided by:** AI (author to confirm).
- **Why:** plain `resume` is the command people run without thinking. It must never buy something they have not agreed to.
- **Pros:** one rule to remember. The CLI prints the flag when it applies.
- **Cons:** the two cases differ: new attempts cost a known amount, a lost reply may cost the same job twice. One flag covers both.
- **Alternatives:** resume that retries on its own, up to a limit; two flags.
- **Keep or change:** keep. Split the flag if someone is ever surprised by a double payment.

### 5.2 An unclear submit error stops the run

- **Decided by:** AI.
- **Why:** fal takes no idempotency key, so after a lost reply nobody knows whether the job exists.
- **Pros:** no double payment unasked. Errors nobody foresaw are treated the same way.
- **Cons:** a short fal hiccup (a 502 or 503 on submit) now stops the run, where it used to retry by itself.
- **Alternatives:** treat 503 as "not accepted" and retry.
- **Keep or change:** change for 503 if the first paid runs show it is common and harmless.

### 5.3 `not_submitted` reuses the row of the attempt

- **Decided by:** AI.
- **Why:** the attempt never happened, so it should not count or add a row.
- **Pros:** still one row per attempt, and a note stays after a lost reply.
- **Cons:** a fixed wrong key leaves no trace in the table.
- **Alternatives:** a row per try; deleting the row.
- **Keep or change:** keep.

### 5.4 Attempt numbers only count up

- **Decided by:** AI.
- **Why:** they are part of the idempotency keys. A spike that restarted them at 1 bought attempt 1 again.
- **Pros:** what was paid for is replayed from its row.
- **Cons:** "attempt 5" of a cap of 3 looks odd in a report. The loops carry `maxAttempts`, so a run that failed before this change can't use `--retry` for the script or shots (read, not run). Only mock runs exist.
- **Alternatives:** a retry counter in the key.
- **Keep or change:** keep.

### 5.5 Apostrophes: the same sound is the same word

- **Decided by:** AI.
- **Why:** "brother's" and "brothers" can't be told apart by ear, and an STT picks either. "We're" and "were" can.
- **Pros:** closes D1 without failing every possessive.
- **Cons:** rules of thumb: `'s` equals `s` after two letters or more, and a list of contractions that people type without the apostrophe. "Y'all" and "ma'am" without it are now rejected (added to D8).
- **Alternatives:** exact spelling, with more human reviews; a pronunciation dictionary.
- **Keep or change:** keep, and extend it from real transcripts.

### 5.6 One-word parts are masked, but not checked in the output

- **Decided by:** AI (author to confirm).
- **Why:** masking is what keeps the line from the LLM, so it has no exception. Checking "no" or "run" in the output would reject ordinary prompts.
- **Pros:** the rule "the LLM never sees the line" holds for every part.
- **Cons:** the LLM can write such a word by chance. A short line also blanks ordinary words of the idea (D22). A whole line of one word is still checked as before, so D7 stays open.
- **Alternatives:** no masking of one-word parts; checking all of them.
- **Keep or change:** decide together with D7.

## 6. Problems during the run

- **A first version of the retry lost state.** After a person chose "regenerate" and the next submit failed, resume asked them again. Found by trying failure combinations, after all tests had passed. `timeTravel()` without input starts from the previous step's output. Fixed (D18).
- **An old test asserted the D2 bug** (that brackets are always dropped). It was rewritten to say where they are dropped.
- **The tests had gaps.** Undoing the fixes one by one showed four changes that no test noticed. Tests were added for all four.
- These are not in the [AI log](../ai-log.md) yet.

## 7. Known defects and limits

New in this report:

| ID | Severity | Defect, with input and result | Evidence level | Suggested fix | Status |
| --- | --- | --- | --- | --- | --- |
| D17 | High | A line that shares its words with our own fixed prompt text failed at `plan_shots`, after the voiceover was paid for. Line "No.", fixed text "No dialogue" | Run offline | – | Fixed in `a7aaf75` |
| D18 | Medium | A loop that failed partway resumed from an older state: a human "regenerate" was forgotten, and a script attempt got a second row | Run offline | – | Fixed in `a7aaf75` |
| D19 | High | Symbols that are spoken are dropped from the line. "2 + 2" heard "2 2": match. The same for "=", "@", "°", the minus in "-5" and the slash in "3/4" | Run offline | Turn them into words on both sides, or reject the line at `ingest` | Open |
| D20 | High, rare | Accents are removed, also where they change the word. "Résumé" heard "resume", "exposé" heard "expose": match | Run offline | Keep accents where the plain spelling is another word | Open |
| D21 | Medium | Number words that digits can't show may be missing. "Two hundred and five" without "and", "one hundred percent" without "one": match | Run offline | None known: an STT that writes "205" hides the words. Compare literally when the STT wrote words | Open |
| D22 | Low | Masking a short line blanks ordinary words. Line "We're.": "They were tired" becomes "They [LINE] tired", so the prompt is worse | Run offline | Decide with D7 | Open |
| D23 | Medium | An LLM timeout counts as a failed attempt: three in a row and the run needs `--retry`. architecture.md says a timeout fails the run and plain `resume` continues | Run offline | Decide which is wanted, then align the two | Open |
| D24 | Medium | A crash between a submit and storing its ID is still resubmitted by plain `resume`, unlike a lost reply. A known [cut corner](../cut-corners.md), now inconsistent with D6 | Read | Treat it as `unconfirmed` | Open |

A limit of D2: how a real voice treats brackets in the line is not checked. A voice that reads them oddly fails the check, which is safe.

Defects from earlier reports:

| ID | Status |
| --- | --- |
| D1, D2, D3, D5, D6 | Fixed in `a7aaf75` |
| D4 | Fixed in `a7aaf75`, except the check of the keys at start |
| D8 | Open, slightly larger: "y'all" / "yall" and "ma'am" / "maam" are now rejected too |
| D10 | Open, and more important: every `--retry` can spend again |
| D7, D9, D11, D12, D13, D14, D15, D16 | Open, unchanged |

## 8. Cost and latency

Nothing was paid, so nothing was measured. List-price estimates for a run: [first report](01-2026-11-30-pipeline-build.md), section 8. What changed:

- A `--retry` after the shot cap can cost as much as the shot's first set of tries: up to $5.53 for a 15 s shot at 1080p (3 × 15 s, estimate).
- A job submitted again after a lost reply is recorded once, so a double payment does not show in `cost_usd`. The row's note says it may have happened.
- The test suite is slower: about 40 s, from 20 s.

## 9. Corrections

| Claim | Where | What is true | Fixed? |
| --- | --- | --- | --- |
| `pnpm resume` re-runs any failed run | README, architecture.md, CLI | Some need `--retry`, some can't be helped | Yes |
| A double payment is possible only after a crash | cut-corners.md | A lost reply was a second way. It now waits for `--retry` | Yes |
| The line can't leak into a video prompt "by construction" | ADR 0011, the message of commit `cf280a8` | It could (D5). It holds now for every tested case; accepted ADRs are not edited | Code fixed |
| The retry hint was the only loss after a cap | First report, D3 | A failure in the middle of a loop also lost state (D18) | Code fixed |
| A timeout of the LLM fails the run and leaves the row `submitted` | architecture.md | It counts as a failed attempt (D23) | No |
| A 360p video costs about $0.25–0.50 | README | $0.22 to $0.82 without retries | No |
| All run settings are frozen at start | architecture.md | All but shot concurrency | No |

## 10. What could change

| Change | Gain | Cost |
| --- | --- | --- |
| Reject a line with symbols or digits that the check can't verify, and ask for words | No unchecked words (D19, D21) | Some ideas need rewording |
| Retry a submit that got a 503 | Fewer stopped runs | A small risk of paying twice |
| Treat the crash window like a lost reply (D24) | One rule for every uncertain submit | A run killed in that instant needs `--retry` |

## 11. What could be added

Nothing new beyond the [first report](01-2026-11-30-pipeline-build.md), section 11, where the maximum cost per run is now the most useful. Effort S. One addition: the mutation check of section 4 as a script in the repo, so it can be repeated. Effort S.

## 12. Next steps and open decisions

1. Fix D19 and D20, with tests first.
2. Add the spending limit (D10).
3. Add apostrophe and bracket cases to the STT acceptance check (D16), then run it live (about $0.05, estimate).
4. Make one real 360p video, then kill and resume one.
5. Use the real transcripts to settle D8 and D21.

| Open decision | Options | Recommendation |
| --- | --- | --- |
| `--retry` for both cases | One flag; two flags | One flag |
| Short lines (D7, D22) | Mask and check all; skip lines of 1–2 words | Keep the mask, skip the output check for 1–2 words |
| LLM timeout (D23) | Failed attempt; stop and resume | Failed attempt, and correct architecture.md |
| Crash window (D24) | Resubmit; wait for `--retry` | Wait for `--retry` |
| Ideas without quotes; several quoted parts | As in the first report | Unchanged |
