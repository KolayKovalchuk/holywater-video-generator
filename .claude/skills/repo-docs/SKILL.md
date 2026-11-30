---
name: repo-docs
description: Rules and templates for this repo's docs - ADRs, architecture.md, cut-corners.md, ai-log.md, task specs, README - including how to supersede an ADR. Use before editing or adding any file in docs/, README.md or CLAUDE.md.
---

# Repo docs

The rules live in `CLAUDE.md` ("Rules for editing docs"). This skill is the checklist.

## Before writing

- One home per fact. Grep first: `grep -rn "<fact>" docs CLAUDE.md README.md`. Link the home instead of restating it.
- No references outside the repo: no plan phases, chat names or "doc not in the repo". Task specs in `docs/tasks/` may be linked because they are in the repo.
- Plain, short sentences. Prices appear only in ADRs, as "list price" and the month.
- Risks are framed for a solo test task: a production-only concern gets one clause or the `Full Version:` line.

## Where a fact goes

| Fact | Home |
| --- | --- |
| How it works now (stages, schemas, stores, error policy, layout) | `docs/architecture.md`, the stage's section |
| Why a choice was made, alternatives, prices, model limits | an ADR |
| A deliberate shortcut and its full version | `docs/cut-corners.md` |
| Where AI help was wrong | `docs/ai-log.md` |
| How to run it | `README.md` |
| Rules code must keep | `CLAUDE.md` |
| What a build step must deliver | `docs/tasks/NN-*.md` |

## ADR

File `docs/adr/NNNN-<slug>.md`, next free number:
```
# NNNN — <decision>
Status: Accepted
Date: YYYY-MM-DD
## Context
## Decision
## Alternatives
## Consequences
- ...
- Full Version: ...
```
A choice that is hard to undo or that shapes the code gets one. Link it from the architecture section it affects; `architecture.md` has no ADR list.

**Accepted ADRs are never edited except their Status line.** To change one: new ADR with `Supersedes NNNN` (or "Supersedes the <part> of NNNN; the rest stands"); old Status → `Superseded by [MMMM](MMMM-slug.md)` (or "Partly superseded by"); repoint links in `architecture.md`. An open item in an accepted ADR (e.g. ADR 0009's "Open: N") is answered in `architecture.md`, not by editing the ADR.

## Cut corners row

`| Shortcut | Impact | Effort | Why | Full version | ADR |` — every row has a short Why and Full version, and an ADR link if there is one. With an ADR, both are a summary of it and add no reason that it does not give. Put it under the right topic, sorted by impact (High, Medium, Low), then effort (L, M, S).

## AI log entry

Numbered, newest last: `N. **Title.** what happened → how it was found → what I did.` It is the user's evidence: write it neutrally and tell the user it needs their wording.

## Architecture changes

When code changes a stage, update in the same commit: the stage section, the Overview diagram, the error-policy table, the run-folder or schema tables, and the stage table in `CLAUDE.md`.
