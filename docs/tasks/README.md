# Task specs

One spec per build step, in order. Each spec says what exists after the step, the rules it must keep and the commands that prove it. How the pipeline is built is in [architecture.md](../architecture.md); why, in the [ADRs](../adr/).

| Spec | Step |
| --- | --- |
| [00](00-scaffold.md) | Scaffold: TypeScript, lint, tests, CI, config template |
| [01](01-core-runner.md) | Core runner: config, `generation_jobs`, `generateOnce`, provider interfaces, Mastra workflow, crash-resume test |
| [02](02-parse-script.md) | `ingest`, `parse_line`, `script` |
| [03](03-audio.md) | `tts`, `verify_audio`, human review at the cap, STT acceptance check |
| [04](04-video.md) | `plan_shots`, `video`, `qc_video` |
| [05](05-assemble-final-qc.md) | `assemble`, `qc_final`, `pnpm smoke` |
| [06](06-cli.md) | CLI: `generate`, `resume`, `review`; README run section |
| [07](07-evals.md) | Eval set, `pnpm eval`, report, comparison |
