# Cut corners

## App scope shortcuts

Each shortcut narrows the PoC on purpose. A shortcut that is hard to undo or that shapes the code gets an ADR, which holds its full reasoning. Every row has a short Why and Full version, and a link to its ADR if there is one. If they disagree, the ADR is right.

Shortcuts are grouped by topic. Within a topic they are sorted by impact first, then by effort, the largest first.

- **Impact**: how much the shortcut limits the product or a production rollout. High, Medium or Low.
- **Effort**: the size of the change to reach the full version. L (new stage, service or UI), M (a new provider, module or check), S (config or a swap behind an existing interface).

### Video output

What the generated video contains.

| Shortcut | Impact | Effort | Why | Full version | ADR |
| --- | --- | --- | --- | --- | --- |
| Separate TTS voiceover, no on-screen speaker | High | L | Neither fal nor Google promises word-for-word speech, and a failed check would mean regenerating the whole shot. With a separate voiceover, only the audio is regenerated | An on-screen speaker that keeps the word-for-word guarantee: TTS, then lip-sync onto a face shot, or TTS passed to a video model as reference audio (untested whether it lip-syncs to it), with the original TTS track muxed in | [0007](adr/0007-voiceover-separate-tts.md) |
| No image model: shots are text-to-video, with no keyframe or reference image | High | L | Nobody speaks on screen, so no face has to match between shots, and most videos are 1 shot. A keyframe would add a paid model, a stage and its check for a benefit nobody has measured | Reference images per series (a character sheet and key locations) passed to image-to-video, so characters stay the same across shots and episodes | |
| English only | Medium | M | The task does not require more than one language. Each language needs its own TTS voice, STT setting and normalisation rules | Multilingual TTS and STT, with a voice and an STT language for each line and normalisation per language | [0003](adr/0003-english-only.md) |
| Spoken line is the quoted text, else the whole input | Medium | S | The task's input is free text. One regex finds the line the same way every time, while an LLM could paraphrase it or fail | Structured input (an idea plus lines per character), or a script stage with human approval | [0001](adr/0001-spoken-line-marked-by-quotes.md) |
| One preset narrator voice, emotion fixed in config | Medium | S | Every line and every retry uses the same voice, so it stays the same across both shots. The model's `emotion` parameter is a single setting per line | The LLM picks the emotion (or Eleven v3 audio tags) per line, and there is a voice per character | [0008](adr/0008-tts-minimax-speech-02-hd.md) |

### Quality, review and safety

How the output is checked, by machines and by people.

| Shortcut | Impact | Effort | Why | Full version | ADR |
| --- | --- | --- | --- | --- | --- |
| Human in the loop at one point only: the voiceover, if no take passes the word-for-word check. CLI only, no review UI | High | L | The task wants one command that finishes without a person. The voiceover is the exception: STT can mishear a correct take, and failing the run would waste it | A review queue (web UI) with audio playback, the same pattern before expensive video generation (approving the script) and after the video retry cap | [0009](adr/0009-human-review-after-verify-cap.md) |
| No VLM check of shots: `qc_video` checks only length, 9:16 and the streams | High | M | A paid call per shot and a judge prompt to tune, for a check nobody has calibrated yet. A person watches the final videos before they are shared | A VLM scores a few frames per shot against the shot prompt. A low score regenerates that shot, and the scores go in the eval report | |
| No moderation of the input idea | High | M | One user writing their own ideas. The LLM and video providers still apply their own safety filters | A moderation stage before any paid call: a classifier or LLM checks the idea and the generated prompts, stops on a policy hit and logs it | |
| Small eval set (6–8 ideas) | Medium | L | Cost and time | A versioned set of 50+ ideas, regression runs in CI, a human rating panel | |
| A clip's sound is checked for words only, and is used whole or not at all | Medium | M | Other words would break the word-for-word requirement. Regenerating a clip pays for a whole shot to fix its sound, and removing the voice needs another paid model and the same check again | The sound is checked for speech, music and fit by a model that listens, the voice is removed from clips that have one, and STT runs on the final mix in evals | [0016](adr/0016-clip-sound-under-the-voiceover.md) |
| One fixed strictness for the STT check: the normalised transcript must match the line exactly | Medium | S | The task requires the line word for word, and one fixed rule is the simplest to build and test | Strictness set in config, per project or per line: for example exact, ignore filler words, or allow up to N word edits. Each level is compared in the eval report by its false-failure and false-pass rates | |

### Infrastructure and operations

How runs execute, where state and media live, and how they are observed.

| Shortcut | Impact | Effort | Why | Full version | ADR |
| --- | --- | --- | --- | --- | --- |
| No job queue: the workflow runs inside the CLI process, one run at a time | High | L | One command, one user. Mastra snapshots and `generation_jobs` already give resume, so a queue adds infra with no gain here | A queue or durable engine with workers, so many runs go in parallel and a worker crash does not stop a run. The engine (Temporal-backed Mastra or BullMQ) is not chosen: out of PoC scope | |
| One platform for every generation: video, TTS, STT and all their fallbacks go through fal | High | M | One account, key, client and queue flow (`request_id` in `generation_jobs`). A fal outage stops a run, which for the PoC only means running it again later | A fallback on a second platform for each layer (e.g. the vendor's own API), behind the same provider interfaces, so a fal outage is a config switch plus one mapper | |
| Media files on the local filesystem (`runs/<runId>/`) | Medium | M | No infra to set up, and it keeps "one command" | Object storage for media (e.g. S3). The provider is not chosen: out of PoC scope | |
| libSQL (SQLite file) instead of Postgres for workflow state | Medium | S | No Docker or other infra, it keeps "one command", and `@mastra/libsql` supports run leases | Postgres (`@mastra/pg`) for workflow state | [0004](adr/0004-orchestrator-mastra.md) |
| A crash between a fal submit and storing its `request_id` is resubmitted on resume, so that one job may be paid twice | Low | M | The fal queue takes no client idempotency key, and the window is one HTTP response long. The row is written as `submitting` first, so the case is visible. A lost reply with no crash is handled: it waits for `--retry` | Tag each submit with the idempotency key and look it up on the provider before resubmitting, or reconcile through webhooks | |
| Traces stay on the machine that ran them, with no metrics dashboards and no alerts | Low | M | It is one process, and the person who runs the command sees its exit code. Mastra's metrics have none for TTS, STT and video, and come with cost estimates | Mastra's OpenTelemetry exporter to a shared backend, with metrics and alerts across runs | [0017](adr/0017-local-traces-with-mastra.md) |
| FFmpeg bundled from npm (node-av) instead of a system install | Low | S | Nothing to install beyond `pnpm install`. With a system FFmpeg, every reviewer must install it before the clean-clone test | FFmpeg and ffprobe in the worker's container image at a pinned version, with OS security updates. node-av is dropped, and the probe moves to ffprobe | [0012](adr/0012-assembly-ffmpeg-cli.md) |
