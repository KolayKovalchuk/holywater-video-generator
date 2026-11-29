# AI usage log

Where AI helped, where it was wrong, and what I changed. Entries are added as they happen, newest last.

Format: **what happened → how it was found → what I did**.

## 2026-11-28 — Planning (claude.ai project chat)

1. **Time budget.** Holywater's guide says 8–12 h. AI-made plans tend to be optimistic about how much work fits into a time budget, so I set ~20 h (19 h left when planning started) and asked for a plan that fits that. → Known from earlier experience with AI planning. → The plan keeps 1.5 h of buffer and an hour-11 checkpoint: if there is no end-to-end video by then, scope gets cut, not the write-up time.
2. **Too many tracking files.** Claude proposed four Markdown files at the start (`ai-log`, `cut-corners`, `decisions`, `questions`). → I asked why each was needed. → Two were dropped: `questions.md` wasn't needed and `decisions.md` duplicated the plan. Decisions went to ADRs in `docs/adr/` instead (my suggestion).

## 2026-11-29 — Orchestrator choice (ADR 0004)

3. **Wrong conclusion about Mastra crash-resume.** While comparing LangGraph and Mastra, the AI concluded that Mastra can't cleanly resume a pipeline after a crash, which counted in LangGraph's favour. → I didn't trust it and did extra research in the Mastra docs. → The conclusion was wrong: Mastra resumes interrupted runs (`run.restart()`, `restartAllActiveWorkflowRuns()`) as long as workflow state is in an external store, such as a database (libSQL or Postgres), not in memory. The two are now rated equal on crash-resume, and Mastra was chosen (ADR 0004).
