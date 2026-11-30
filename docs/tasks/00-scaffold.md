# 00 — Scaffold

## Goal
A TypeScript project that typechecks, lints, tests and runs `.ts` files with plain Node, with CI running all of it on every push.

## Context
- [CLAUDE.md](../../CLAUDE.md), "Stack".
- [ADR 0012](../adr/0012-assembly-ffmpeg-cli.md): node-av is the only build-script dependency.

## Constraints
- Node 22.18+ runs `.ts` directly (type stripping): only erasable syntax, `.ts` extensions in imports.
- pnpm 10 through Corepack; `onlyBuiltDependencies` stays `node-av` only.
- `.env` is never committed; `.env.example` lists every key and setting.
- CI needs no FFmpeg setup step.

## Steps
1. `tsconfig.json`: strict, `noUncheckedIndexedAccess`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `allowImportingTsExtensions`, `noEmit`.
2. Biome for lint and format (one dev dependency, no plugins).
3. Vitest config: `src/**/*.test.ts` and `test/**/*.test.ts`.
4. `package.json` scripts: `typecheck`, `lint`, `format`, `test`, `smoke`, `check`, and the CLI commands.
5. `.env.example` with `FAL_KEY`, `ANTHROPIC_API_KEY` and the documented defaults.
6. `.github/workflows/ci.yml`: install, typecheck, lint, test, smoke.

## Acceptance checks
```
pnpm install --frozen-lockfile
pnpm typecheck && pnpm lint && pnpm test
```

## Out of scope
Any pipeline code.
