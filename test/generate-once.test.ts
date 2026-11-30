import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ConfigError,
  GenerationFailedError,
  GenerationTimeoutError,
  SubmitRejectedError,
  SubmitUnconfirmedError,
  TransientError,
} from '../src/core/errors.ts';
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

  it('stores the request_id before polling, then the result and latency', async () => {
    const { provider } = fakeProvider({ pendingPolls: 2 });
    const r = await generateOnceQueued(deps(), id(), provider, { text: 'hi' }, opts);
    expect(r.result.url).toBe('https://x/req-1');
    const [row] = await jobs.listByRun('run-1');
    expect(row).toMatchObject({
      status: 'done',
      request_id: 'req-1',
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

  it.each([
    ['done', false],
    ['failed', true],
  ] as const)(
    'stores no latency for a resumed job that ends %s: nobody watched all of it',
    async (status, failResult) => {
      const first = fakeProvider({ pendingPolls: 1_000_000 });
      await expect(
        generateOnceQueued(deps(), id(), first.provider, { text: 'hi' }, { ...opts, timeoutMs: 30 }),
      ).rejects.toBeInstanceOf(GenerationTimeoutError);
      const second = fakeProvider({ failResult });
      await generateOnceQueued(deps(), id(), second.provider, { text: 'hi' }, opts).catch(() => undefined);
      expect((await jobs.listByRun('run-1'))[0]).toMatchObject({ status, latency_ms: null });
    },
  );

  it('a resumed job that fal reports as failed stores no latency either', async () => {
    const first = fakeProvider({ pendingPolls: 1_000_000 });
    await expect(
      generateOnceQueued(deps(), id(), first.provider, { text: 'hi' }, { ...opts, timeoutMs: 30 }),
    ).rejects.toBeInstanceOf(GenerationTimeoutError);
    const second = fakeProvider();
    second.provider.status = async () => {
      throw new GenerationFailedError('model failed');
    };
    await generateOnceQueued(deps(), id(), second.provider, { text: 'hi' }, opts).catch(() => undefined);
    expect((await jobs.listByRun('run-1'))[0]).toMatchObject({ status: 'failed', latency_ms: null });
  });

  it('an attempt that submits on resume is timed from that submit', async () => {
    const bad = fakeProvider();
    bad.provider.submit = async () => {
      throw new ConfigError('401');
    };
    await generateOnceQueued(deps(), id(), bad.provider, { text: 'hi' }, opts).catch(() => undefined);
    await generateOnceQueued(deps(), id(), fakeProvider().provider, { text: 'hi' }, opts);
    const [row] = await jobs.listByRun('run-1');
    expect(row!.latency_ms).toEqual(expect.any(Number));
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

  it('waits 2 s after a failed poll, however short the interval: an outage is not given up sooner', async () => {
    const { provider } = fakeProvider();
    let polls = 0;
    provider.status = async () => {
      if (++polls === 1) throw new TransientError('HTTP 522');
      return 'done';
    };
    const started = Date.now();
    await generateOnceQueued(deps(), id(), provider, { text: 'hi' }, opts);
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_950);
  });

  it('retries transient submit errors with backoff', async () => {
    const { provider, calls } = fakeProvider({ submitErrors: 2 });
    await generateOnceQueued(deps(), id(), provider, { text: 'hi' }, opts);
    expect(calls.submit).toBe(3);
  });

  it.each([
    ['a wrong key', new ConfigError('401')],
    ['a rejected request', new SubmitRejectedError('422')],
    ['an outage', new TransientError('503')],
  ])('%s at submit leaves the attempt usable (D4)', async (_, error) => {
    const bad = fakeProvider();
    bad.provider.submit = async () => {
      throw error;
    };
    await expect(generateOnceQueued(deps(), id(), bad.provider, { text: 'hi' }, opts)).rejects.toBe(error);
    expect((await jobs.listByRun('run-1'))[0]).toMatchObject({ status: 'not_submitted', request_id: null });
    const ok = fakeProvider();
    await generateOnceQueued(deps(), id(), ok.provider, { text: 'hi' }, opts);
    const all = await jobs.listByRun('run-1');
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ status: 'done', error: null });
  });

  it('never submits twice when the reply to a submit is lost (D6)', async () => {
    const lost = fakeProvider();
    let accepted = 0;
    lost.provider.submit = async () => {
      accepted++;
      throw new SubmitUnconfirmedError('socket hang up');
    };
    const run = () => generateOnceQueued(deps(), id(), lost.provider, { text: 'hi' }, opts);
    await expect(run()).rejects.toBeInstanceOf(SubmitUnconfirmedError);
    await expect(run()).rejects.toBeInstanceOf(SubmitUnconfirmedError);
    expect(accepted).toBe(1);
    expect((await jobs.listByRun('run-1'))[0]!.status).toBe('unconfirmed');
  });

  it('treats an unknown submit error as a lost reply (D6)', async () => {
    const odd = fakeProvider();
    odd.provider.submit = async () => {
      throw new Error('something new');
    };
    await expect(generateOnceQueued(deps(), id(), odd.provider, { text: 'hi' }, opts)).rejects.toBeInstanceOf(
      SubmitUnconfirmedError,
    );
    expect((await jobs.listByRun('run-1'))[0]!.status).toBe('unconfirmed');
  });

  it('keys include the run, stage, shot, attempt, model and request', async () => {
    const { provider, calls } = fakeProvider();
    await generateOnceQueued(deps(), id(), provider, { text: 'hi' }, opts);
    await generateOnceQueued(deps(), id({ runId: 'run-2' }), provider, { text: 'hi' }, opts);
    await generateOnceQueued(deps(), id(), provider, { text: 'other' }, opts);
    expect(calls.submit).toBe(3);
  });

  it('--reuse-generations takes a finished job from an earlier run without paying again', async () => {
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
    expect(row).toMatchObject({ status: 'done', latency_ms: null });
    expect(row!.reused_from).toBeTruthy();
  });

  it('a trace span never fails a call that was paid for (ADR 0017)', async () => {
    const child = { end: vi.fn(), error: vi.fn() };
    const span = { createChildSpan: () => child } as never;
    const { provider } = fakeProvider();
    // The span looks up the row once more, after the result was stored: that read fails.
    provider.result = async () => {
      vi.spyOn(jobs, 'findByKey')
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('database is locked'));
      return { url: 'https://x/paid' };
    };
    const r = await generateOnceQueued({ ...deps(), span }, id(), provider, { text: 'hi' }, opts);
    expect(r.result.url).toBe('https://x/paid');
    expect(child.end).toHaveBeenCalledWith({ metadata: { job_id: null, status: null } });
  });

  it('a result that was stored before makes no span: nothing was called', async () => {
    const createChildSpan = vi.fn(() => ({ end: vi.fn(), error: vi.fn() }));
    const traced = { ...deps(), span: { createChildSpan } as never };
    await generateOnceQueued(traced, id(), fakeProvider().provider, { text: 'hi' }, opts);
    await generateOnceQueued(traced, id(), fakeProvider().provider, { text: 'hi' }, opts);
    expect(createChildSpan).toHaveBeenCalledTimes(1);
  });

  it('records synchronous LLM calls as one row per attempt', async () => {
    const llmId = id({ stage: 'script', providerKind: 'llm', model: 'anthropic/x' });
    const r = await generateOnceSync(deps(), llmId, { p: 1 }, async () => ({ a: 1 }), {
      timeoutMs: 1_000,
      reuse: false,
    });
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
