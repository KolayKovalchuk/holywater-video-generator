# Report — <what the run did>

<!--
How to use
- One file per long run: docs/reports/NN-YYYY-MM-DD-<slug>.md, NN being the next free number. Copy this file and delete the comments.
- Reader: the author and outside reviewers. It must make sense to someone who was not there:
  no chat references, no questions to one person, nothing that is not in the repo.
- A report is a snapshot of one commit. It is not updated when the code changes: the next report says what changed.
  A factual error in it is fixed in place and noted in section 9.
- It is not a home for design facts. Link architecture.md, ADRs, cut-corners.md and the AI log; don't restate them.
- Check every claim on the commit named below before writing it. If it was not checked, say so.
- No time budget or hours. Prices are list-price estimates unless they come from generation_jobs.
- Keep every section. If one is empty, write "None" and why.

Evidence levels (use these words everywhere)
- Run live:   ran against the real models or services.
- Run offline: ran with mocks, stubs or a test.
- Read:       concluded from the code or docs, not run.
- Not checked.
-->

| | |
| --- | --- |
| Date | YYYY-MM-DD |
| Branch and commit | `<branch>` at `<sha>`, compared with `<base branch>` at `<sha>` |
| Goal | <one sentence> |
| Result | Done / partly done / not done |
| Paid spend | $<sum from generation_jobs>, or "none: no paid call was made" |
| Work split | <what the author decided, what the AI did> |

## 1. Summary

<!-- 5 bullets at most. What works, what doesn't, the biggest risk, the recommendation. Bad news first if it changes how to read the rest. -->

## 2. Goal and result

<!-- One row per exit criterion, agreed before the run. A criterion met only on mocks is "Offline only". -->

| Criterion | Result | Evidence level | Evidence |
| --- | --- | --- | --- |
| | Met / Offline only / Not met | | command, test or file |

## 3. What was done

<!-- By area, with links to the code. What exists now that did not before. Size of the change. -->

| Area | Where | What |
| --- | --- | --- |
| | | |

Done outside the original goal: <!-- or None -->

Not done: <!-- or None, with the reason -->

## 4. How it was verified

<!-- Exact commands and results on the commit above. Then what each check can't show. -->

| Check | Result | Evidence level | What it can't show |
| --- | --- | --- | --- |
| | | | |

## 5. Decisions

<!--
Only choices made in this run. Choices that already have an ADR are linked, not repeated.
"Decided by" is Author, AI, or AI (author to confirm). Order by how much each one shapes the result.
If a decision is hard to undo, write the ADR and link it here.
-->

### 5.1 <decision>

- **Decided by:**
- **Why:**
- **Pros:**
- **Cons:**
- **Alternatives:**
- **Keep or change:** <!-- with the trigger that would change it -->

## 6. Problems during the run

<!-- What went wrong and how it was found and fixed. AI mistakes belong in the AI log: link the entry. -->

## 7. Known defects and limits

<!--
IDs are unique across all reports: D1, D2, … continue from the last report.
High: breaks a promise of the product, loses money or makes a run unrecoverable. Medium: wrong in some cases, workaround exists.
Low: cosmetic, metrics, or developer-only.
Input and result must be enough for a reader to reproduce it.
-->

| ID | Severity | Defect, with input and result | Evidence level | Suggested fix | Status |
| --- | --- | --- | --- | --- | --- |
| | | | | | Open / Fixed in `<sha>` / Accepted |

Defects from earlier reports: <!-- each one still open, and each one closed since -->

## 8. Cost and latency

<!-- From generation_jobs: per stage, total, worst case. If nothing was paid: say so and give list-price estimates, marked as estimates. -->

## 9. Corrections

<!-- Claims in the docs, in earlier reports or in this one that turned out to be wrong, and whether the text is fixed. -->

| Claim | Where | What is true | Fixed? |
| --- | --- | --- | --- |
| | | | |

## 10. What could change

<!-- Changes to what exists, with gain and cost. -->

## 11. What could be added

<!-- New features: value and effort (S: small change, M: new module or provider, L: new stage or service). Don't repeat cut-corners.md. -->

## 12. Next steps and open decisions

<!-- Ordered steps. Then the decisions that are open, with the options and a recommendation. -->
