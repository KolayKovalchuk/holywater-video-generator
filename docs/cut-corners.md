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
| – | No human review of the script or of failed shots; the voiceover review (after the verify cap) is CLI-only, with no review UI | | | [0009](adr/0009-human-review-after-verify-cap.md) |
| – | Media files on the local filesystem (`runs/<runId>/`) | No infra to set up, and it keeps "one command" | Object storage for media. The provider is not chosen: out of PoC scope | |
| – | No job queue: the workflow runs inside the CLI process, one run at a time | One command, one user. Mastra snapshots and `generation_jobs` already give resume, so a queue adds infra with no gain here | A queue or durable engine with workers, so many runs go in parallel and a worker crash does not stop a run. The engine (Temporal-backed Mastra or BullMQ) is not chosen: out of PoC scope | |
| – | One fixed strictness for the STT check: the normalised transcript must match the line exactly | The task requires the line word for word, and one fixed rule is the simplest to build and test | Strictness set in config, per project or per line: for example exact, ignore filler words, or allow up to N word edits. Each level is compared in the eval report by its false-failure and false-pass rates | |
| – | No image model: shots are text-to-video, with no keyframe or reference image | Nobody speaks on screen, so no face has to match between shots, and most videos are 1 shot. A keyframe would add a paid model, a stage and its check for a benefit nobody has measured | Reference images per series (a character sheet and key locations) passed to image-to-video, so characters stay the same across shots and episodes | |
| – | One platform for every generation: video, TTS, STT and all their fallbacks go through fal | One account, key, client and queue flow (`request_id` in `generation_jobs`). A fal outage stops a run, which for the PoC only means running it again later | A fallback on a second platform for each layer (e.g. the vendor's own API), behind the same provider interfaces, so a fal outage is a config switch plus one mapper | |
| – | No moderation of the input idea | One user writing their own ideas. The LLM and video providers still apply their own safety filters | A moderation stage before any paid call: a classifier or LLM checks the idea and the generated prompts, stops on a policy hit and logs it | |
| – | No VLM check of shots: `qc_video` checks only length, 9:16 and the streams | A paid call per shot and a judge prompt to tune, for a check nobody has calibrated yet. A person watches the final videos (Phase 6) | A VLM scores a few frames per shot against the shot prompt. A low score regenerates that shot, and the scores go in the eval report | |
| – | Small eval set (6–8 ideas) | Cost and time | A versioned set of 50+ ideas, regression runs in CI, a human rating panel | |
| – | Cost and latency in logs and the `generation_jobs` table only | No time for dashboards | Tracing with dashboards and alerts. The tool (e.g. Mastra's built-in tracing, OpenTelemetry or an LLM tracing tool) is not chosen: out of PoC scope | |
