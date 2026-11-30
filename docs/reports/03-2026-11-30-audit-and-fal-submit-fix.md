# Report — audit of hardcoded values, and one fal submit per job

| | |
| --- | --- |
| Date | 2026-11-30 |
| Branch and commit | `feat/pipeline-build` at `4389cab`, compared with `491e19f` |
| Goal | Find hardcoded values and inconsistent handling, then fix the one serious defect found, with a failing test first |
| Result | Done offline. One defect fixed, the smaller ones are open |
| Paid spend | None: no paid call was made. 21 requests reached the real fal by mistake, with a dummy key (section 6) |
| Work split | The author asked for the audit, had its list checked again for proof, and chose what to fix. Claude Code did the audit, the fix, the test and this report |

Evidence levels: **Run live** (real models), **Run offline** (mocks, stubs or tests), **Read** (from the code, not run), **Not checked**.

## 1. Summary

- **A fal submit whose reply was lost was sent up to 4 times by fal's own client (D25).** One 1080p shot of 8 s could create 4 jobs, about $3.93 at list price, with one row in `generation_jobs`. Fixed in `4389cab`.
- So D6 was only partly fixed before, and [report 02](02-2026-11-30-defect-fixes.md) is wrong about it (section 9).
- The audit's first list had about 45 items. Checked again for proof, 10 were real: D25, and the 9 groups D26–D34. Those cost cents at most, or only mislead.
- Still nothing has run against a real model.
- Recommendation: fix D26, D27 and D32 before the first paid run, next to D10, D19 and D20.

## 2. Goal and result

| Criterion | Result | Evidence level | Evidence |
| --- | --- | --- | --- |
| Each reported problem has proof | Met for D25–D34. D33 and D34 are in part Read | Run offline, Read | Section 7 |
| A test fails on the old code | Met | Run offline | [test/fal-submit.test.ts](../../test/fal-submit.test.ts): 11 of 16 fail on `491e19f` |
| A lost reply is never sent again unasked | Offline only | Run offline | The same test, and section 4 |

## 3. What was done

| Area | Where | What |
| --- | --- | --- |
| fal submit (D25) | [real-transport.ts](../../src/providers/fal/real-transport.ts) | A submit carries an aborted signal, which stops the client's repeats. Our `fetch` drops the signal, so the request is sent and its reply read in full |
| Test | [test/fal-submit.test.ts](../../test/fal-submit.test.ts) | The real client against a stubbed `fetch`, with sockets blocked. 16 cases |

Done outside the original goal: None.

Not done: D26–D34. They were not part of the fix that was asked for.

## 4. How it was verified

| Check | Result | Evidence level | What it can't show |
| --- | --- | --- | --- |
| The new test on the old code | 11 of 16 fail | Run offline | – |
| Typecheck, lint, tests and smoke, run one by one (`pnpm check` itself was not called) | Pass: 232 of 232 tests, smoke passes | Run offline | Anything about real models |
| Node's real `fetch` against a local server: a 502, a reset, a reply cut off while it is read | Old code 4 submits each, new code 1 | Run offline | How the real fal fails |
| A 1080p run on real adapters with a faked network, one reply lost | Old code: 2 jobs, printed DONE. New code: 1 job, stops, asks for `--retry` | Run offline | – |
| That run afterwards: `pnpm resume`, then `--retry` | Nothing submitted, then one submit and DONE | Run offline | – |
| Undoing each half of the fix in a copy of the repo | The test fails both times | Run offline | – |
| D7, D8, D19, D20, D21, D22 | Still reproduce | Run offline | – |

## 5. Decisions

### 5.1 An aborted signal stops the client's repeats

- **Decided by:** AI (author to confirm).
- **Why:** the client has no option that reaches its queue calls. An aborted signal is the one stop condition it checks.
- **Pros:** errors stay the client's own, so their classification did not change. It also covers a reply cut off while it is read.
- **Cons:** it relies on how the client works inside. A new version could break it, and the test would show that.
- **Alternatives:** a `fetch` that throws an error the client does not repeat: rejected, it misses a cut-off reply. Our own HTTP calls to the queue: more code to keep.
- **Keep or change:** keep. Change if fal's client gets a working option.

### 5.2 Polling and fetching keep the client's retries

- **Decided by:** AI (author to confirm).
- **Why:** they only read. Without them, about 20 s of outage would fail a run.
- **Pros:** a short outage does not stop a run.
- **Cons:** two retry layers there. One status check can take about 30 s, so a timeout can end that much late.
- **Alternatives:** one layer, with backoff in `generateOnce`.
- **Keep or change:** keep until D34 is decided.

### 5.3 A submit does not use fal's backup host

- **Decided by:** AI. It follows from 5.1.
- **Why:** the client skips its backup host once the signal is aborted.
- **Pros:** one request per submit, with no exception.
- **Cons:** if fal's main host can't be reached, only the 3 retries of `generateOnce` are left. No attempt is used up.
- **Alternatives:** allow the backup host only when no connection was made.
- **Keep or change:** keep.

## 6. Problems during the run

- **21 requests reached the real fal.** The client takes `fetch` when it is created, and one probe replaced it later, with no socket block. The requests had the key `x`, a made-up endpoint and empty input. fal refused them all. The author had ruled out network calls. Every later probe and the new test block sockets.
- **The first audit list was mostly not real, and missed D25.** Several probes used fakes of their own. Running the real adapters showed which items held.
- **The first version of the new test missed one half of the fix.** Undoing that half still passed. The stub now respects an aborted signal, as the real `fetch` does.
- [AI log](../ai-log.md), entry 13.

## 7. Known defects and limits

| ID | Severity | Defect, with input and result | Evidence level | Suggested fix | Status |
| --- | --- | --- | --- | --- | --- |
| D25 | High | fal's client ignores `maxRetries: 0` on queue calls. A submit answered with 429, 502, 503 or 504, reset or timed out was sent 4 times, and 8 times over two hosts with no connection. With 4 lost replies, 4 jobs | Run offline | – | Fixed in `4389cab` |
| D26 | Medium | Settings of fal models are checked only in the mapper. `--resolution 1080` fails after LLM, TTS and STT ($0.003 at list price), and settings are frozen, so the run is lost | Run offline | Check them at start, as for the LLM | Open |
| D27 | Medium | The printed command can't work: a refused voice ID says `pnpm resume`, a misspelled LLM model says `--retry`. Both fail again after the config is fixed | Run offline | Decide by error type, not by text | Open |
| D28 | Medium | An LLM 400, 402 or 404 uses up all 3 attempts. architecture.md says a refused request uses up none, but a test asserts it for the 400 | Run offline | Decide which is wanted, then align the two | Open |
| D29 | Low | LLM replies that fail the schema are billed but recorded with no cost, and not counted as unpriced | Run offline | Record the cost of failed attempts | Open |
| D30 | Low | `pnpm acceptance:stt` leaves 9 Whisper calls with no known price out of its total, without saying so | Run offline | Print the number of unpriced calls | Open |
| D31 | Low | `pnpm acceptance:stt --models <typo>` submits 9 TTS jobs ($0.04 at list price), then refuses the name | Run offline | Check the names first | Open |
| D32 | Medium | `pnpm smoke` does not read `.env`. With a broken `FFMPEG_PATH` there it passes, and `generate` fails | Run offline | Load `.env`, as the other commands do | Open |
| D33 | Low | Eval reports say `seedance-2 360p` when 720p was sent, and that the LLM never saw the line when it did (no quotes) | Run offline; the text of the second is fixed in the code (Read) | Print what was sent, reword | Open |
| D34 | Low | Docs and code differ: 15 config keys are not in `.env.example`; unknown flags exit 1, documented as 2; not every limit is config; polling retries differ from the error policy | Run offline, the limits Read | Align them | Open |

Defects from earlier reports:

| ID | Status |
| --- | --- |
| D6 | Fixed in `a7aaf75` inside `generateOnce`, and in `4389cab` for fal's client (D25) |
| D7, D8, D19, D20, D21, D22 | Open, checked again |
| D13 | Open, checked again: 9 HTTP calls on a 429 or 500 |
| D14 | Open. Since [ADR 0015](../adr/0015-any-router-model-as-script-llm.md) models other than the default get the fixed temperature |
| D16 | Open (Read) |
| D23 | Open, checked again with the real adapter: 3 timeouts use up the attempts |
| D4 (keys tried out at start), D9, D10, D11, D12, D15, D24 | Open, not checked again |

## 8. Cost and latency

Nothing was paid, so nothing was measured. List-price estimates for D25 before the fix, video only, 1080p (prices: [ADR 0006](../adr/0006-video-models.md)):

| Shot | One job | Worst case, 4 jobs |
| --- | --- | --- |
| 8 s | $0.98 | $3.93 |
| 15 s | $1.84 | $7.37 |

The database showed one job at most.

## 9. Corrections

Earlier reports are not edited.

| Claim | Where | What is true | Fixed? |
| --- | --- | --- | --- |
| fal's client repeats a submit only when no connection was made | Report 02, section 4 | It repeated it up to 3 times, also after a lost reply (D25) | Code fixed |
| D6 is fixed, and its criterion is met | Report 02, sections 2 and 7 | Only inside `generateOnce` | Code fixed |
| The client's own retries are off | Comment in `real-transport.ts` | They were on for every queue call | Yes |
| A factual error in a report is fixed in place | [TEMPLATE.md](TEMPLATE.md) | Old reports are not changed: a new one corrects them | No |

## 10. What could change

| Change | Gain | Cost |
| --- | --- | --- |
| Check the settings of fal models at start (D26) | No lost runs from a typo | Small |
| Choose the printed command by error type (D27) | The hint always works | Small |
| One retry layer for polling (D34) | One policy, as the error policy says | Small, but backoff must outlast a short outage |

## 11. What could be added

- Tests that run the pipeline on the fallback models. A mock run with all three passed, but no test does it. Effort S.

## 12. Next steps and open decisions

1. Fix D26, D27 and D32, with tests first.
2. Fix D19 and D20, and add the spending limit (D10).
3. Run `pnpm acceptance:stt` live (about $0.05, estimate), then one real 360p video.

| Open decision | Options | Recommendation |
| --- | --- | --- |
| LLM 4xx (D28) | Uses up an attempt; does not | Does not |
| LLM timeout (D23) | Failed attempt; stop and resume | Failed attempt, and correct architecture.md |
| TEMPLATE.md on factual errors | Fix in place; new report only | New report only, and correct the template |
