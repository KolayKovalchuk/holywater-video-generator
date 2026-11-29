# 0009 — Human review of the voiceover only after the verify retries run out
Status: Accepted
Date: 2026-11-29
## Context
`verify_audio` runs STT on each TTS take and compares the normalised transcript with the line ([ADR 0007](0007-voiceover-separate-tts.md)). A mismatch regenerates the audio, up to N tries. STT can mishear a correct take (numbers, names, odd punctuation), so a correct line can fail every try. Then the run fails, and the TTS money is wasted.

Constraints:
- The task wants one command that produces the video file, finished "without you".
- The PoC is fully automatic ([ADR 0001](0001-spoken-line-marked-by-quotes.md)), and `pnpm eval` runs the test set unattended.
- The task's Part 2 asks where the pipeline has, or deliberately has not, points for human-in-the-loop.
- Mastra can pause a step with `suspend()` and continue it with `resume()` and a typed `resumeSchema`. The state is kept in the libSQL snapshots ([ADR 0004](0004-orchestrator-mastra.md)).
## Decision
A human reviews the voiceover only when the automatic loop has used up its N tries. Below the cap nothing changes.
- **Below the cap:** a mismatch regenerates the audio with the same settings. This stays fully automatic.
- **At the cap, review mode (the default for `pnpm generate`):** the run keeps the take with the smallest word diff and suspends. The command exits with the run ID, the diff, the path of that take and the command to continue: `pnpm review <runId>`.
- **`pnpm review <runId>`:** shows the diff and the audio path, then resumes with `{ decision: "approve" | "regenerate" | "fail", note?: string }`.
  - `approve`: the pipeline continues with that take.
  - `regenerate`: one more automatic round of N tries.
  - `fail`: the run ends with the diff report.
- **At the cap, unattended mode (`--no-review`, always on in `pnpm eval`):** no suspend. The run fails with the diff report, so evals never block.
- **Every decision is recorded:** who decided (`stt` or `human`), the decision, the diff and the note, in the same libSQL file. A take approved by a human is labelled "human-verified", never "STT-verified".
## Alternatives
- **Suspend on every mismatch:** rejected. A run would need a person even when a retry would pass for cents, and the PoC would no longer finish on its own.
- **No human step; fail at the cap:** this is unattended mode, kept for evals. Rejected as the default, because a likely false failure throws away a correct take and the money spent on it.
- **Accept at the cap if the diff is "small":** rejected. A one-word drop is a small diff and a real failure. Telling the two apart is the normaliser's job, not a threshold's.
## Consequences
- Easier: a false failure costs a minute of listening, not a lost run.
- Easier: the share of escalations a human approves is a measured STT false-failure rate. It goes in the eval report and shows whether the normaliser needs work.
- Easier: the Part 2 human-in-the-loop answer is working code, not a plan.
- Harder: a run has a third end state, "suspended, needs review", next to "done" and "failed". The CLI, the exit codes and the README must cover it.
- Harder: about 1 h more build work (suspend and resume wiring, the `review` command, a test of the resume path).
- Risk: the human approves a take that really drops a word. Mitigation: `review` shows the word diff next to the audio path, and the decision is labelled "human-verified" in the report.
- Open: the value of N, and the CLI exit code for "suspended".
- Full Version: a review queue (web UI) with audio playback, the same pattern before expensive video generation (approving the script) and after the video retry cap.
