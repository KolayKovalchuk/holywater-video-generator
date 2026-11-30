import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GenerationFailedError, GenerationTimeoutError, TransientError } from '../src/core/errors.ts';
import { silentLogger } from '../src/core/logger.ts';
import { openDb } from '../src/db/db.ts';
import { JobsRepo } from '../src/db/jobs.ts';
import { generateOnceQueued, generateOnceSync, type JobIdentity } from '../src/generation/generate-once.ts';
import type { QueuedProvider } from '../src/providers/types.ts';
import { cleanup, tempDir } from './helpers.ts';

type Req = { text: string };
type Res = { url: string };

/** A scripted provider that counts calls. */
function fakeProvider(opts: { pendingPolls?: number; failResult?: boolean; submitErrors?: number } = {}) {
  const calls = { submit: 0, status: 0, result: 0 };
  let polls = 0;
  let submitErrors = opts.submitErrors ?? 0;
  const provider: QueuedProvider<Req, Res> = {
    model: 'test-model',
    endpointId: 'test/endpoint',
    mapInput: (req) => ({ text: req.text }),
    async submit() {
      calls.submit++;
      if (submitErrors-- > 0) throw new TransientError('429');
      return `req-${calls.submit}`;
    },
    async status() {
      calls.status++;
      return polls++ < (opts.pendingPolls ?? 0) ? 'pending' : 'done';
    },
    async result(id) {
      calls.result++;
      if (opts.failResult) throw new GenerationFailedError('model failed');
      return { url: `https://x/${id}` };
    },
    estimateCost: () => 0.5,
  };
  return { provider, calls };
}

const id = (over: Partial<JobIdentity> = {}): JobIdentity => ({
  runId: 'run-1',
  stage: 'tts',
  shotIndex: null,
  attempt: 1,
  providerKind: 'tts',
  model: 'test-model',
  ...over,
});
const opts = { timeoutMs: 5_000, pollIntervalMs: 1, reuse: false, backoffBaseMs: 1 };

describe('generateOnce', () => {
  let dir: string;
  let jobs: JobsRepo;
  beforeEach(async () => {
    dir = await tempDir('hw-gen-');
    jobs = new JobsRepo(await openDb(`file:${path.join(dir, 'db.sqlite')}`));
  });
  afterEach(async () => {
    jobs.db.close();
    await cleanup(dir);
  });
  const deps = () => ({ jobs, logger: silentLogger });

  it('stores the request_id before polling, then the result, cost and latency', async () => {
    const { provider } = fakeProvider({ pendingPolls: 2 });
    const r = await generateOnceQueued(deps(), id(), provider, { text: 'hi' }, opts);
    expect(r.result.url).toBe('https://x/req-1');
    const [row] = await jobs.listByRun('run-1');
    expect(row).toMatchObject({
      status: 'done',
      request_id: 'req-1',
      cost_usd: 0.5,
      attempt: 1,
      stage: 'tts',
    });
    expect(row!.latency_ms).toBeGreaterThanOrEqual(0);
  });

  it('returns the stored result for the same key, without calling the provider again', async () => {
    const { provider, calls } = fakeProvider();
    await generateOnceQueued(deps(), id(), provider, { text: 'hi' }, opts);
    const again = await generateOnceQueued(deps(), id(), provider, { text: 'hi' }, opts);
    expect(again.result.url).toBe('https://x/req-1');
    expect(calls.submit).toBe(1);
    expect(await jobs.listByRun('run-1')).toHaveLength(1);
  });

  it('polls a job with a stored request_id instead of submitting again (resume)', async () => {
    const first = fakeProvider({ pendingPolls: 1_000_000 });
    // The first process times out while the job is still pending; the row stays `submitted`.
    await expect(
      generateOnceQueued(deps(), id(), first.provider, { text: 'hi' }, { ...opts, timeoutMs: 30 }),
    ).rejects.toBeInstanceOf(GenerationTimeoutError);
    expect((await jobs.listByRun('run-1'))[0]).toMatchObject({ status: 'submitted', request_id: 'req-1' });
    // The resumed process polls req-1 and never submits.
    const second = fakeProvider();
    const r = await generateOnceQueued(deps(), id(), second.provider, { text: 'hi' }, opts);
    expect(second.calls.submit).toBe(0);
    expect(r.result.url).toBe('https://x/req-1');
  });

  it('marks a failed job and throws GenerationFailedError; the same attempt stays failed', async () => {
    const { provider } = fakeProvider({ failResult: true });
    await expect(generateOnceQueued(deps(), id(), provider, { text: 'hi' }, opts)).rejects.toBeInstanceOf(
      GenerationFailedError,
    );
    expect((await jobs.listByRun('run-1'))[0]!.status).toBe('failed');
    const ok = fakeProvider();
    await expect(generateOnceQueued(deps(), id(), ok.provider, { text: 'hi' }, opts)).rejects.toBeInstanceOf(
      GenerationFailedError,
    );
    expect(ok.calls.submit).toBe(0);
    // A new attempt is a new key and a new row.
    await generateOnceQueued(deps(), id({ attempt: 2 }), ok.provider, { text: 'hi' }, opts);
    expect(await jobs.listByRun('run-1')).toHaveLength(2);
  });

  it('retries transient submit errors with backoff', async () => {
    const { provider, calls } = fakeProvider({ submitErrors: 2 });
    await generateOnceQueued(deps(), id(), provider, { text: 'hi' }, opts);
    expect(calls.submit).toBe(3);
  });

  it('keys include the run, stage, shot, attempt, model and request', async () => {
    const { provider, calls } = fakeProvider();
    await generateOnceQueued(deps(), id(), provider, { text: 'hi' }, opts);
    await generateOnceQueued(deps(), id({ runId: 'run-2' }), provider, { text: 'hi' }, opts);
    await generateOnceQueued(deps(), id(), provider, { text: 'other' }, opts);
    expect(calls.submit).toBe(3);
  });

  it('--reuse-generations takes a finished job from an earlier run at $0', async () => {
    const { provider, calls } = fakeProvider();
    await generateOnceQueued(deps(), id(), provider, { text: 'hi' }, opts);
    const r = await generateOnceQueued(
      deps(),
      id({ runId: 'run-2' }),
      provider,
      { text: 'hi' },
      { ...opts, reuse: true },
    );
    expect(r.reused).toBe(true);
    expect(calls.submit).toBe(1);
    const [row] = await jobs.listByRun('run-2');
    expect(row).toMatchObject({ status: 'done', cost_usd: 0 });
    expect(row!.reused_from).toBeTruthy();
    expect(await jobs.totalCost()).toBe(0.5);
  });

  it('records synchronous LLM calls as one row per attempt', async () => {
    const llmId = id({ stage: 'script', providerKind: 'llm', model: 'anthropic/x' });
    const r = await generateOnceSync(
      deps(),
      llmId,
      { p: 1 },
      async () => ({ result: { a: 1 }, costUsd: 0.001 }),
      {
        timeoutMs: 1_000,
        reuse: false,
      },
    );
    expect(r.result).toEqual({ a: 1 });
    await expect(
      generateOnceSync(
        deps(),
        { ...llmId, attempt: 2 },
        { p: 1 },
        async () => {
          throw new Error('schema mismatch');
        },
        { timeoutMs: 1_000, reuse: false },
      ),
    ).rejects.toThrow('schema mismatch');
    const rows = await jobs.listByRun('run-1');
    expect(rows.map((r) => [r.attempt, r.status, r.request_id])).toEqual([
      [1, 'done', null],
      [2, 'failed', null],
    ]);
  });
});
