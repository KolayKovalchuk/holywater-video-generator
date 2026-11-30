# Cut corners

## App scope shortcuts

Each shortcut narrows the PoC on purpose. A shortcut that is hard to undo or that shapes the code gets an ADR, which holds its reasoning. Every other shortcut is explained in its row. A row has either an ADR link or its Why and Full version, never both.

Shortcuts are grouped by topic. Within a topic they are sorted by impact first, then by effort, the largest first.

- **Impact**: how much the shortcut limits the product or a production rollout. High, Medium or Low.
- **Effort**: the size of the change to reach the full version. L (new stage, service or UI), M (a new provider, module or check), S (config or a swap behind an existing interface).

### Video output

What the generated video contains.

| ID | Shortcut | Impact | Effort | Why | Full version | ADR |
| --- | --- | --- | --- | --- | --- | --- |
| D3 | Separate TTS voiceover, no on-screen speaker | High | L | | | [0007](adr/0007-voiceover-separate-tts.md) |
| – | No image model: shots are text-to-video, with no keyframe or reference image | High | L | Nobody speaks on screen, so no face has to match between shots, and most videos are 1 shot. A keyframe would add a paid model, a stage and its check for a benefit nobody has measured | Reference images per series (a character sheet and key locations) passed to image-to-video, so characters stay the same across shots and episodes | |
| D6 | English only | Medium | M | | | [0003](adr/0003-english-only.md) |
| D2 | Spoken line is the quoted text, else the whole input | Medium | S | | | [0001](adr/0001-spoken-line-marked-by-quotes.md) |
| – | One preset narrator voice, emotion fixed in config | Medium | S | | | [0008](adr/0008-tts-minimax-speech-02-hd.md) |

### Quality, review and safety

How the output is checked, by machines and by people.

| ID | Shortcut | Impact | Effort | Why | Full version | ADR |
| --- | --- | --- | --- | --- | --- | --- |
| – | No human review of the script or of failed shots; the voiceover review (after the verify cap) is CLI-only, with no review UI | High | L | | | [0009](adr/0009-human-review-after-verify-cap.md) |
| – | No VLM check of shots: `qc_video` checks only length, 9:16 and the streams | High | M | A paid call per shot and a judge prompt to tune, for a check nobody has calibrated yet. A person watches the final videos before they are shared | A VLM scores a few frames per shot against the shot prompt. A low score regenerates that shot, and the scores go in the eval report | |
| – | No moderation of the input idea | High | M | One user writing their own ideas. The LLM and video providers still apply their own safety filters | A moderation stage before any paid call: a classifier or LLM checks the idea and the generated prompts, stops on a policy hit and logs it | |
| – | Small eval set (6–8 ideas) | Medium | L | Cost and time | A versioned set of 50+ ideas, regression runs in CI, a human rating panel | |
| – | One fixed strictness for the STT check: the normalised transcript must match the line exactly | Medium | S | The task requires the line word for word, and one fixed rule is the simplest to build and test | Strictness set in config, per project or per line: for example exact, ignore filler words, or allow up to N word edits. Each level is compared in the eval report by its false-failure and false-pass rates | |

### Infrastructure and operations

How runs execute, where state and media live, and how they are observed.

| ID | Shortcut | Impact | Effort | Why | Full version | ADR |
| --- | --- | --- | --- | --- | --- | --- |
| – | No job queue: the workflow runs inside the CLI process, one run at a time | High | L | One command, one user. Mastra snapshots and `generation_jobs` already give resume, so a queue adds infra with no gain here | A queue or durable engine with workers, so many runs go in parallel and a worker crash does not stop a run. The engine (Temporal-backed Mastra or BullMQ) is not chosen: out of PoC scope | |
| – | One platform for every generation: video, TTS, STT and all their fallbacks go through fal | High | M | One account, key, client and queue flow (`request_id` in `generation_jobs`). A fal outage stops a run, which for the PoC only means running it again later | A fallback on a second platform for each layer (e.g. the vendor's own API), behind the same provider interfaces, so a fal outage is a config switch plus one mapper | |
| – | Media files on the local filesystem (`runs/<runId>/`) | Medium | M | No infra to set up, and it keeps "one command" | Object storage for media. The provider is not chosen: out of PoC scope | |
| – | Cost and latency in logs and the `generation_jobs` table only | Medium | M | No time for dashboards | Tracing with dashboards and alerts. The tool (e.g. Mastra's built-in tracing, OpenTelemetry or an LLM tracing tool) is not chosen: out of PoC scope | |
| – | Cost is a list-price estimate per attempt, not the billed amount; models with no listed price record no cost | Medium | M | fal results carry no cost, and reconciling bills is not needed to compare runs | Reconcile each `request_id` with the provider's billing or usage data and store the billed amount next to the estimate | |
| – | libSQL (SQLite file) instead of Postgres for workflow state | Medium | S | | | [0004](adr/0004-orchestrator-mastra.md) |
| – | A crash between a fal submit and storing its `request_id` is resubmitted on resume, so that one job may be paid twice | Low | M | The fal queue takes no client idempotency key, and the window is one HTTP response long. The row is written as `submitting` first, so the case is visible. A lost reply with no crash is handled: it waits for `--retry` | Tag each submit with the idempotency key and look it up on the provider before resubmitting, or reconcile through webhooks | |
| – | FFmpeg bundled from npm (node-av) instead of a system install | Low | S | | | [0012](adr/0012-assembly-ffmpeg-cli.md) |
