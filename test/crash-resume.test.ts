import { spawn } from 'node:child_process';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sleep } from '../src/core/time.ts';
import { openDb } from '../src/db/db.ts';
import { JobsRepo, STAGES } from '../src/db/jobs.ts';
import { createMockProviders } from '../src/providers/index.ts';
import { resumeRun, startRun } from '../src/workflow/runs.ts';
import { mockDir } from '../src/workflow/runtime.ts';
import { cleanup, IDEA_QUOTED, mockRuntime, NO_REVIEW_OPTS, tempDir, testConfig } from './helpers.ts';

/**
 * A run is killed (SIGKILL) while a paid video job is being polled, then resumed in another
 * process. The resumed run must finish without submitting any paid job a second time (ADR 0004,
 * ADR 0005): the video job is polled by its stored request_id.
 */

const LEASE_TTL_MS = '2000';

describe('crash-resume', () => {
  let root: string;
  beforeAll(async () => {
    root = await tempDir('hw-crash-');
    process.env.MASTRA_AGENT_THREAD_LEASE_TTL_MS = LEASE_TTL_MS;
  });
  afterAll(async () => {
    await cleanup(root);
  });

  it.each(['video', 'verify_clip_audio'] as const)(
    'finishes a run killed during %s with pnpm resume, without repeating paid stages',
    async (stage) => {
      const dir = path.join(root, stage);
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

      // Wait until the stage's job is submitted (request_id stored), then kill the process.
      const config = testConfig(dir);
      const db = await openDb(config.dbUrl);
      const jobs = new JobsRepo(db);
      let runId = '';
      const deadline = Date.now() + 60_000;
      for (;;) {
        runId = /RUN_ID=(\S+)/.exec(out)?.[1] ?? '';
        if (runId) {
          const rows = await jobs.listByRun(runId);
          if (rows.some((r) => r.stage === stage && r.status === 'submitted' && r.request_id)) break;
        }
        if (child.exitCode !== null) throw new Error(`child exited early: ${out}\n${err}`);
        if (Date.now() > deadline) throw new Error(`no ${stage} job submitted in time: ${out}\n${err}`);
        await sleep(100);
      }
      child.kill('SIGKILL');
      await new Promise((r) => child.once('exit', r));

      const before = await jobs.listByRun(runId);
      const fake = createMockProviders({ dir: mockDir(config) }).transport;
      const submittedBefore = await fake.submittedCount();
      expect(before.filter((r) => r.stage === stage)).toHaveLength(1);

      // Resume in this process (a new process from the run's point of view).
      const rt = await mockRuntime(dir, { delayMs: 3000 });
      const waits: string[] = [];
      const outcome = await resumeRun(rt, runId, { maxWaitMs: 30_000, onWait: (m) => waits.push(m) });
      expect(outcome.status).toBe('done');

      const after = await jobs.listByRun(runId);
      // No paid stage ran twice: one script call, one TTS take, two STT calls, one video job.
      for (const stage of STAGES) {
        expect(
          after.filter((r) => r.stage === stage),
          stage,
        ).toHaveLength(1);
      }
      const job = after.find((r) => r.stage === stage)!;
      expect(job.status).toBe('done');
      expect(job.request_id).toBe(before.find((r) => r.stage === stage)!.request_id);
      // After the kill the fake fal queue saw only the stages that had not started yet.
      const notStarted = stage === 'video' ? 1 : 0;
      expect(await fake.submittedCount()).toBe(submittedBefore + notStarted);
      // The resumed part of the run is a trace of its own, found by the run ID (ADR 0017).
      await rt.close();
      const traces = await db.execute(
        'SELECT name, endedAt FROM mastra_ai_spans WHERE parentSpanId IS NULL AND endedAt IS NOT NULL',
      );
      expect(traces.rows.map((r) => r.name)).toEqual([`run ${runId} (mock)`]);
      db.close();
      await rt.close();
    },
    120_000,
  );

  /** A run that failed at a cap, then is killed while its `--retry` waits for a paid job. */
  it.each([
    ['tts', { speech: { '1': 'drop', '2': 'drop' } } as const],
    ['video', { wrongAspect: { 'google/gemini-omni-flash/v1.2/text-to-video': [1, 2, 3] } }],
  ] as const)(
    'a run killed during a retry of %s resumes without a second submit',
    async (stage, faults) => {
      const sub = path.join(root, `retry-${stage}`);
      let rt = await mockRuntime(sub, { faults: faults as never });
      const failed = await startRun(rt, IDEA_QUOTED, NO_REVIEW_OPTS);
      expect(failed).toMatchObject({ status: 'failed', next: 'retry' });
      const { runId } = failed;
      const before = (await rt.jobs.listByRun(runId)).filter((r) => r.stage === stage).length;
      await rt.close();

      const child = spawn(
        process.execPath,
        [
          '--disable-warning=ExperimentalWarning',
          path.join(import.meta.dirname, 'fixtures', 'retry-child.ts'),
          sub,
          runId,
        ],
        {
          env: {
            ...process.env,
            MASTRA_AGENT_THREAD_LEASE_TTL_MS: LEASE_TTL_MS,
            FAKE_FAL_DELAY_MS: '3000',
            LOG_LEVEL: 'silent',
          },
          stdio: 'ignore',
        },
      );
      const config = testConfig(sub);
      const db = await openDb(config.dbUrl);
      const jobs = new JobsRepo(db);
      const deadline = Date.now() + 60_000;
      const stageRows = async () => (await jobs.listByRun(runId)).filter((r) => r.stage === stage);
      while (!(await stageRows()).slice(before).some((r) => r.status === 'submitted' && r.request_id)) {
        if (child.exitCode !== null || Date.now() > deadline) throw new Error('the retry submitted nothing');
        await sleep(50);
      }
      child.kill('SIGKILL');
      await new Promise((r) => child.once('exit', r));
      const requestId = (await stageRows()).at(-1)!.request_id;
      const submitted = await createMockProviders({ dir: mockDir(config) }).transport.submittedCount();

      rt = await mockRuntime(sub, { delayMs: 3000 });
      expect((await resumeRun(rt, runId, { maxWaitMs: 30_000 })).status).toBe('done');
      const after = await stageRows();
      expect(after).toHaveLength(before + 1);
      expect(after.at(-1)).toMatchObject({ status: 'done', request_id: requestId });
      if (stage === 'video') {
        const now = await createMockProviders({ dir: mockDir(config) }).transport.submittedCount();
        // Only the clip check, which had not started when the process was killed.
        expect(now).toBe(submitted + 1);
      }
      db.close();
      await rt.close();
    },
    120_000,
  );
});
