# 02 — `ingest`, `parse_line`, `script`

## Goal
The idea is checked, the spoken line is found by one regex, and the LLM writes one shared description and 2 shot prompts without ever seeing a quoted line.

## Context
- [architecture.md](../architecture.md): "`ingest`", "`parse_line`", "`script`".
- [ADR 0001](../adr/0001-spoken-line-marked-by-quotes.md), [ADR 0003](../adr/0003-english-only.md), [ADR 0011](../adr/0011-llm-claude-haiku-5-5.md), [ADR 0014](../adr/0014-llm-sees-an-idea-without-quotes.md).

## Constraints
- No LLM picks or rewrites the line.
- A quoted line is replaced with `[LINE]` before the call; with no quotes the LLM sees the idea. An output containing the line's words fails the attempt.
- The stage calls only `LlmProvider`; provider options live in the options mapper.
- Each LLM attempt is one `generation_jobs` row.

## Steps
1. `src/text/line.ts`: quoted text (straight or curly) else the whole input; several quoted parts join in order; masked idea.
2. `ingest` and `parse_line` steps.
3. `src/providers/llm/`: Mastra-agent `LlmProvider`, per-provider options mapper, list prices, mock.
4. `script` step in a `.dountil()` loop with the validation error as feedback; `script_result` gate.

## Acceptance checks
```
pnpm test src/text/line.test.ts test/pipeline.test.ts
```
Tests: the quoted line is extracted exactly; no quotes gives the whole input; the LLM sees `[LINE]` and never a quoted line; with no quotes the LLM sees the idea; invalid output is retried with feedback, then fails after 3 attempts; an output containing the line fails the attempt.

## Out of scope
Script approval by a human. A second LLM in agreement mode.
