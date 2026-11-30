import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type AppConfig, loadConfig, type RunOptions } from '../src/config/config.ts';
import { silentLogger } from '../src/core/logger.ts';
import type { FakeFaults } from '../src/providers/fal/fake-transport.ts';
import type { LlmProvider } from '../src/providers/types.ts';
import { createRuntime, type Runtime } from '../src/workflow/runtime.ts';

export const IDEA_QUOTED =
  'A tired detective stares at the rain and says "We were never partners, Jack. You just never noticed."';

export const REVIEW_OPTS: RunOptions = { review: true, subtitles: true, reuseGenerations: false };
export const NO_REVIEW_OPTS: RunOptions = { review: false, subtitles: true, reuseGenerations: false };

export async function tempDir(prefix = 'hw-test-'): Promise<string> {
  return mkdtemp(path.join(tmpdir(), prefix));
}

export function testConfig(runsDir: string, extra: Record<string, string> = {}): AppConfig {
  return loadConfig({
    RUNS_DIR: runsDir,
    POLL_INTERVAL_MS: '20',
    LOG_LEVEL: 'silent',
    ...extra,
  });
}

export async function mockRuntime(
  runsDir: string,
  opts: {
    faults?: Partial<FakeFaults>;
    env?: Record<string, string>;
    llm?: LlmProvider;
    delayMs?: number;
  } = {},
): Promise<Runtime> {
  return createRuntime({
    config: testConfig(runsDir, opts.env),
    mode: 'mock',
    logger: silentLogger,
    faults: { failJobs: {}, speech: {}, wrongAspect: {}, ...opts.faults },
    mockDelayMs: opts.delayMs ?? 0,
    ...(opts.llm ? { mockLlm: opts.llm } : {}),
  });
}

export async function cleanup(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}
