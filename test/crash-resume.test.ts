import { spawn } from 'node:child_process';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sleep } from '../src/core/time.ts';
import { openDb } from '../src/db/db.ts';
import { JobsRepo } from '../src/db/jobs.ts';
import { createMockProviders } from '../src/providers/index.ts';
import { resumeRun } from '../src/workflow/runs.ts';
import { mockDir } from '../src/workflow/runtime.ts';
import { cleanup, IDEA_QUOTED, mockRuntime, tempDir, testConfig } from './helpers.ts';

/**
 * A run is killed (SIGKILL) while a paid video job is being polled, then resumed in another
 * process. The resumed run must finish without submitting any paid job a second time (ADR 0004,
 * ADR 0005): the video job is polled by its stored request_id.
 */

const LEASE_TTL_MS = '2000';

describe('crash-resume', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await tempDir('hw-crash-');
    process.env.MASTRA_AGENT_THREAD_LEASE_TTL_MS = LEASE_TTL_MS;
  });
  afterAll(async () => {
    await cleanup(dir);
  });

  it('finishes a killed run with pnpm resume, without repeating paid stages', async () => {
    const child = spawn(
      process.execPath,
      [
        '--disable-warning=ExperimentalWarning',
        path.join(import.meta.dirname, 'fixtures', 'run-child.ts'),
        dir,
        IDEA_QUOTED,
      ],
      {
        env: {
          ...process.env,
          MASTRA_AGENT_THREAD_LEASE_TTL_MS: LEASE_TTL_MS,
          // Every fake fal job stays pending for 3 s, so the kill lands while a job is in flight.
          FAKE_FAL_DELAY_MS: '3000',
          LOG_LEVEL: 'silent',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let out = '';
    let err = '';
    child.stdout.on('data', (d: Buffer) => {
      out += d.toString();
    });
    child.stderr.on('data', (d: Buffer) => {
      err += d.toString();
    });

    // Wait until the video job is submitted (request_id stored), then kill the process.
    const config = testConfig(dir);
    const db = await openDb(config.dbUrl);
    const jobs = new JobsRepo(db);
    let runId = '';
    const deadline = Date.now() + 60_000;
    for (;;) {
      runId = /RUN_ID=(\S+)/.exec(out)?.[1] ?? '';
      if (runId) {
        const rows = await jobs.listByRun(runId);
        if (rows.some((r) => r.stage === 'video' && r.status === 'submitted' && r.request_id)) break;
      }
      if (child.exitCode !== null) throw new Error(`child exited early: ${out}\n${err}`);
      if (Date.now() > deadline) throw new Error(`no video job submitted in time: ${out}\n${err}`);
      await sleep(100);
    }
    child.kill('SIGKILL');
    await new Promise((r) => child.once('exit', r));

    const before = await jobs.listByRun(runId);
    const fake = createMockProviders({ dir: mockDir(config) }).transport;
    const submittedBefore = await fake.submittedCount();
    expect(before.filter((r) => r.stage === 'video')).toHaveLength(1);

    // Resume in this process (a new process from the run's point of view).
    const rt = await mockRuntime(dir, { delayMs: 3000 });
    const waits: string[] = [];
    const outcome = await resumeRun(rt, runId, { maxWaitMs: 30_000, onWait: (m) => waits.push(m) });
    expect(outcome.status).toBe('done');

    const after = await jobs.listByRun(runId);
    // No paid stage ran twice: one script call, one TTS take, one STT call, one video job.
    for (const stage of ['script', 'tts', 'verify_audio', 'video'] as const) {
      expect(
        after.filter((r) => r.stage === stage),
        stage,
      ).toHaveLength(1);
    }
    const video = after.find((r) => r.stage === 'video')!;
    expect(video.status).toBe('done');
    expect(video.request_id).toBe(before.find((r) => r.stage === 'video')!.request_id);
    // The fake fal queue saw no new submission after the kill.
    expect(await fake.submittedCount()).toBe(submittedBefore);
    db.close();
    await rt.close();
  }, 120_000);
});
