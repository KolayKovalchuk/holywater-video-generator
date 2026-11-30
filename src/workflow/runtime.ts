import path from 'node:path';
import { ConsoleLogger } from '@mastra/core/logger';
import { Mastra } from '@mastra/core/mastra';
import { LibSQLStore } from '@mastra/libsql';
import type { AppConfig } from '../config/config.ts';
import { errorMessage } from '../core/errors.ts';
import { createLogger, type Logger } from '../core/logger.ts';
import { type Db, openDb } from '../db/db.ts';
import { DecisionsRepo } from '../db/decisions.ts';
import { JobsRepo } from '../db/jobs.ts';
import { setFfmpegPath } from '../media/index.ts';
import type { FakeFaults } from '../providers/fal/fake-transport.ts';
import { createMockProviders, createRealProviders, type Providers } from '../providers/index.ts';
import type { LlmProvider } from '../providers/types.ts';
import type { PipelineDeps } from './deps.ts';
import {
  buildPipeline,
  buildScriptOnlyPipeline,
  type Pipeline,
  type ScriptOnlyPipeline,
} from './pipeline.ts';
import { createObservability } from './tracing.ts';

export type RuntimeOptions = {
  config: AppConfig;
  /** `mock` runs every model through its offline mock (no network, no cost). */
  mode: 'real' | 'mock';
  logger?: Logger;
  /** Mock mode: fault injection and job delay for tests. */
  faults?: FakeFaults;
  mockDelayMs?: number;
  mockLlm?: LlmProvider;
  /** Use these providers instead of building them (tests). */
  providers?: Providers;
};

export type Runtime = {
  config: AppConfig;
  db: Db;
  jobs: JobsRepo;
  decisions: DecisionsRepo;
  providers: Providers;
  deps: PipelineDeps;
  mastra: Mastra;
  workflow: Pipeline;
  /** ingest → parse_line → script only, for `pnpm eval --script-only`. */
  scriptWorkflow: ScriptOnlyPipeline;
  logger: Logger;
  close(): Promise<void>;
};

export function mockDir(config: AppConfig): string {
  return path.join(config.runsDir, '.mock-fal');
}

export async function createRuntime(opts: RuntimeOptions): Promise<Runtime> {
  const { config } = opts;
  if (config.FFMPEG_PATH) setFfmpegPath(config.FFMPEG_PATH);
  const logger = opts.logger ?? createLogger();
  const db = await openDb(config.dbUrl);
  const jobs = new JobsRepo(db);
  const decisions = new DecisionsRepo(db);
  const providers =
    opts.providers ??
    (opts.mode === 'mock'
      ? createMockProviders({
          dir: mockDir(config),
          ...(opts.mockDelayMs !== undefined ? { delayMs: opts.mockDelayMs } : {}),
          ...(opts.faults ? { faults: opts.faults } : {}),
          ...(opts.mockLlm ? { llm: opts.mockLlm } : {}),
        })
      : createRealProviders(config));
  const deps: PipelineDeps = { providers, jobs, decisions, logger, runsDir: config.runsDir };
  const pipeline = buildPipeline(deps, { shotConcurrency: config.SHOT_CONCURRENCY });
  const storage = new LibSQLStore({ id: 'pipeline-store', url: config.dbUrl });
  const observability = createObservability();
  const mastra = new Mastra({
    observability,
    workflows: { videoPipeline: pipeline, scriptOnly: buildScriptOnlyPipeline(deps) },
    storage,
    logger: new ConsoleLogger({
      level: (process.env.MASTRA_LOG_LEVEL as 'debug' | 'info' | 'warn' | 'error' | 'silent') ?? 'silent',
    }),
  });
  const workflow = mastra.getWorkflow('videoPipeline') as unknown as Pipeline;
  const scriptWorkflow = mastra.getWorkflow('scriptOnly') as unknown as ScriptOnlyPipeline;
  let closed = false;
  return {
    config,
    db,
    jobs,
    decisions,
    providers,
    deps,
    mastra,
    workflow,
    scriptWorkflow,
    logger,
    async close() {
      if (closed) return;
      closed = true;
      // Spans are written in batches: without this, a command that exits loses the last ones.
      await observability.shutdown().catch((error: unknown) => {
        logger.warn('the last trace spans were not saved', { error: errorMessage(error) });
      });
      db.close();
    },
  };
}
