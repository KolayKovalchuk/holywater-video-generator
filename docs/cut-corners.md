# Cut corners

## App scope shortcuts

Each shortcut narrows the PoC on purpose. A shortcut that is hard to undo or that shapes the code gets an ADR, which holds its reasoning. Every other shortcut is explained in its row. A row has either an ADR link or its Why and Full version, never both.

| ID | Shortcut | Why | Full version | ADR |
| --- | --- | --- | --- | --- |
| D2 | Spoken line is the quoted text, else the whole input | | | [0001](adr/0001-spoken-line-marked-by-quotes.md) |
| D3 | Separate TTS voiceover, no on-screen speaker | | | [0007](adr/0007-voiceover-separate-tts.md) |
| D6 | English only | | | [0003](adr/0003-english-only.md) |
| – | One preset narrator voice, emotion fixed in config | | | [0008](adr/0008-tts-minimax-speech-02-hd.md) |
| – | libSQL (SQLite file) instead of Postgres for workflow state | | | [0004](adr/0004-orchestrator-mastra.md) |
| – | FFmpeg bundled from npm (node-av) instead of a system install | | | [0012](adr/0012-assembly-ffmpeg-cli.md) |
| – | No job queue: the workflow runs inside the CLI process, one run at a time | One command, one user. Mastra snapshots and `generation_jobs` already give resume, so a queue adds infra with no gain here | A queue or durable engine with workers (Temporal-backed Mastra, or BullMQ), so many runs go in parallel and a worker crash does not stop a run | |
| – | One fixed strictness for the STT check: the normalised transcript must match the line exactly | The task requires the line word for word, and one fixed rule is the simplest to build and test | Strictness set in config, per project or per line: for example exact, ignore filler words, or allow up to N word edits. Each level is compared in the eval report by its false-failure and false-pass rates | |
| – | No image model: shots are text-to-video, with no keyframe or reference image | Nobody speaks on screen, so no face has to match between shots, and most videos are 1 shot. A keyframe would add a paid model, a stage and its check for a benefit nobody has measured | Reference images per series (a character sheet and key locations) passed to image-to-video, so characters stay the same across shots and episodes | |
| – | Small eval set (6–8 ideas) | Cost and time | A versioned set of 50+ ideas, regression runs in CI, a human rating panel | |
| – | Cost and latency in logs and the `generation_jobs` table only | No time for dashboards | Tracing (e.g. OpenTelemetry or an LLM tracing tool) with dashboards and alerts | |
