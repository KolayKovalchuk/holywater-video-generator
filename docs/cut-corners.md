# Cut corners

## App scope shortcuts

Each shortcut narrows the PoC on purpose. A shortcut that is hard to undo or that shapes the code gets an ADR, which holds its reasoning. Every other shortcut is explained in its row. A row has either an ADR link or its Why and Full version, never both.

| ID | Shortcut | Why | Full version | ADR |
| --- | --- | --- | --- | --- |
| D2 | Spoken line is the quoted text, else the whole input | | | [0001](adr/0001-spoken-line-marked-by-quotes.md) |
| D3 | Voiceover, no lip sync | | | [0002](adr/0002-voiceover-no-lip-sync.md) |
| D6 | English only | | | [0003](adr/0003-english-only.md) |
| – | libSQL (SQLite file) instead of Postgres for workflow state | | | [0004](adr/0004-orchestrator-mastra.md) |
| – | Small eval set (6–8 ideas) | Cost and time | A versioned set of 50+ ideas, regression runs in CI, a human rating panel | |
| – | Cost and latency in logs and the `generation_jobs` table only | No time for dashboards | Tracing (e.g. OpenTelemetry or an LLM tracing tool) with dashboards and alerts | |
