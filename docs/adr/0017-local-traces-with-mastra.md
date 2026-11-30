# 0017 — Mastra traces in the local libSQL file, for viewing only
Status: Accepted
Date: 2026-11-30
## Context
[ADR 0004](0004-orchestrator-mastra.md) counted Mastra's tracing as a benefit, but it was never turned on. `generation_jobs` has the status and latency of every paid attempt, and the snapshot has the time of every step. Some things are in neither:
- The snapshot keeps only the last pass of a loop. After three voiceover takes, two are gone from it.
- After a schema failure, the row of a `script` attempt has the validation error, but not the answer that failed.
- LLM tokens are stored nowhere. The provider reports them, so they are not an estimate.
- What Mastra finally sends to the LLM is not stored, only what `script` asked for.

The paid calls are mostly fal jobs. The LLM is one stage.
## Decision
**Mastra's tracing is on for every run. Spans go to the libSQL file that already holds the snapshots** (`@mastra/observability` with `MastraStorageExporter`).
- Traces are for people to look at. `generation_jobs` stays the only source of job state and latency, and no code reads a trace: not resume, not the evals.
- Every paid call gets one span under its step, with the job's row ID and final status. Mastra's own step span is not enough: a step that hands a failed attempt to its loop ends as "success".
- `script` passes its span to the LLM provider, so the agent's spans are nested under it. The agent is not registered in Mastra, and without this they are not recorded.
- Every trace is named after the run ID, and says if it is a mock run.
- A command waits for the last spans before it exits. A span that can't be saved is dropped: tracing never fails a run.
- Model chunks, processors and loop conditions are not recorded. They repeat what their parents hold.

**`pnpm studio` opens Mastra Studio on these traces**, from the `mastra` dev dependency. It serves no workflows and no agents, so nothing paid can be started from it. It listens on this machine only, with telemetry and downloads off.
## Alternatives
- Mastra's metrics and their dashboard: rejected. They cover agents, models, tools and workflows, so TTS, STT, video and steps have none. Token metrics come with cost estimates from a price list, and this app shows no guessed costs. They also need DuckDB, because libSQL stores no metrics. DuckDB lets one process open the file, so a run started while Studio is open saves no trace.
- Langfuse, LangSmith and other LLM tracing tools: rejected. They are built around LLM calls, and need an account or a server.
- OpenTelemetry to a backend: rejected for the PoC. It joins the traces of several services, and this is one process.
- Mastra Platform: rejected. It needs an account, and ideas and lines would leave the machine.
- Sentry or alerts: rejected. The person who runs the command sees its exit code.
- Mastra's scorers and feedback: rejected. `verify_decisions` already stores every verdict.
- Percentiles: rejected. With 8 runs, p95 is the slowest one.
- Splitting a fal job's latency with the `inference_time` that fal reports: not built. In the first real run it was 22.2 s of 23.3 s for the video, 2.3 of 3.8 for TTS and 0.6 of 2.9 for STT. The video's time is the model's. The rest of TTS and STT includes our 2 s poll interval.
- No tracing: rejected for what the Context lists.
## Consequences
- Easier: a run with retries can be read as one tree, with every pass, every paid call and the LLM's exact input and answer.
- Easier: the LLM's spans show what reached it, so a test can check there that a quoted line did not.
- Harder: a killed run loses its last spans, up to 5 s of them, and leaves others open for good. A restart or a retry starts a new trace with the same name. A review continues the old one.
- Harder: step spans hold the idea and the line. They stay on this machine, like the snapshots, which hold the same.
- Harder: `mastra` adds about 120 MB to a development install.
- Not shown: HTTP retries inside the AI SDK. A retried LLM call is one longer span.
- Full Version: Mastra's OpenTelemetry exporter to a shared backend, with metrics and alerts across runs, sampling and a retention limit.
