# 0001 — The spoken line is the quoted text, else the whole input
Status: Accepted
Date: 2026-11-28
## Context
The input is a 1–3 sentence idea, and the line in it must be spoken word for word. The pipeline needs a rule for which words are the line. The PoC must run with no human in the loop, and there are 19 hours to build it.
## Decision
The text in double quotes is the line. With no quotes, the whole input is the line. One regex handles it: no LLM, no guessing, no failure case.
## Alternatives
- An LLM picks the line out of the idea: rejected, because it can paraphrase or fail, which breaks the verbatim requirement.
- Structured input (an idea plus lines per character): rejected for the PoC, because the task's input is a free-text idea.
- A script stage writes the lines and a human approves them: rejected for the PoC, because the PoC is fully automatic.
## Consequences
- Easier: the line is deterministic and testable, and the verbatim check has one exact target.
- Harder: an idea with no quotes is read aloud whole, including any stage directions in it.
- Only one line per video, with no per-character lines.
- Full Version: structured input, or a script stage with human approval. See [cut corners](../cut-corners.md).
