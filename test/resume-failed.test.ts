import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ConfigError,
  SubmitRejectedError,
  SubmitUnconfirmedError,
  TransientError,
} from '../src/core/errors.ts';
import { createMockLlm } from '../src/providers/llm/mock-llm.ts';
import { resumeRun, reviewRun, startRun } from '../src/workflow/runs.ts';
import type { Runtime } from '../src/workflow/runtime.ts';
import { cleanup, IDEA_QUOTED, mockRuntime, NO_REVIEW_OPTS, REVIEW_OPTS, tempDir } from './helpers.ts';

/** Every failed run that could still succeed can be brought back (D3, D4, D6). */

const VIDEO = 'google/gemini-omni-flash/v1.2/text-to-video';
const LONG_IDEA = `A narrator says "${Array.from({ length: 45 }, (_, i) => ['the', 'cold', 'river', 'keeps', 'every', 'old', 'secret'][i % 7]).join(' ')}."`;

describe('resuming failed runs', () => {
  let dir: string;
  let rt: Runtime | undefined;
  beforeEach(async () => {
    dir = await tempDir('hw-resume-');
  });
  afterEach(async () => {
    await rt?.close();
    rt = undefined;
    await cleanup(dir);
  });

  type Opts = Parameters<typeof mockRuntime>[1];
  /** A new process from the run's point of view. */
  const open = async (opts?: Opts): Promise<Runtime> => {
    await rt?.close();
    rt = await mockRuntime(dir, opts);
    return rt;
  };
  const rows = async (runId: string, stage: string) =>
    (await rt!.jobs.listByRun(runId)).filter((r) => r.stage === stage);
  /** Makes submits of one kind fail; counts how many jobs the provider really accepted. */
  const breakSubmit = (
    r: Runtime,
    kind: 'tts' | 'stt' | 'video',
    before: () => Error | null,
    after?: () => Error | null,
  ) => {
    const providers = r.deps.providers as unknown as Record<string, (m: string) => Record<string, unknown>>;
    const original = providers[kind]!.bind(providers);
    const count = { accepted: 0 };
    providers[kind] = (model: string) => {
      const p = original(model);
      return {
        ...p,
        submit: async (req: unknown) => {
          const error = before();
          if (error) throw error;
          const id = await (p.submit as (x: unknown) => Promise<string>)(req);
          count.accepted++;
          const lost = after?.();
          if (lost) throw lost;
          return id;
        },
      };
    };
    return count;
  };

  // ---------- D3: a cap ----------

  it('script cap: plain resume pays nothing, --retry gives a new budget and finishes', async () => {
    const r = await open({ llm: createMockLlm(() => ({ bad: 1 })) });
    const out = await startRun(r, IDEA_QUOTED, NO_REVIEW_OPTS);
    expect(out).toMatchObject({ status: 'failed', next: 'retry' });

    await open();
    expect(await resumeRun(rt!, out.runId)).toMatchObject({ status: 'failed', next: 'retry' });
    expect(await rows(out.runId, 'script')).toHaveLength(3);

    expect((await resumeRun(rt!, out.runId, { retry: true })).status).toBe('done');
    expect((await rows(out.runId, 'script')).map((x) => x.attempt)).toEqual([1, 2, 3, 4]);
  });

  it('--retry can be used more than once; each use is one more budget', async () => {
    const bad = () => createMockLlm(() => ({ bad: 1 }));
    const r = await open({ llm: bad() });
    const out = await startRun(r, IDEA_QUOTED, NO_REVIEW_OPTS);
    await open({ llm: bad() });
    expect(await resumeRun(rt!, out.runId, { retry: true })).toMatchObject({
      status: 'failed',
      next: 'retry',
    });
    expect(await rows(out.runId, 'script')).toHaveLength(6);
    await open();
    expect((await resumeRun(rt!, out.runId, { retry: true })).status).toBe('done');
    expect(await rows(out.runId, 'script')).toHaveLength(7);
  });

  it('verify cap with --no-review: --retry makes new takes and keeps the old ones', async () => {
    const r = await open({ faults: { speech: { '1': 'drop', '2': 'drop' } } });
    const out = await startRun(r, IDEA_QUOTED, NO_REVIEW_OPTS);
    expect(out).toMatchObject({ status: 'failed', next: 'retry' });
    await open();
    expect((await resumeRun(rt!, out.runId)).status).toBe('failed');
    expect(await rows(out.runId, 'tts')).toHaveLength(2);
    const done = await resumeRun(rt!, out.runId, { retry: true });
    expect(done).toMatchObject({ status: 'done', output: { label: 'STT-verified' } });
    expect((await rows(out.runId, 'tts')).map((x) => x.attempt)).toEqual([1, 2, 3]);
  });

  it('verify cap: --retry gives the full number of tries, not one', async () => {
    const r = await open({ faults: { speech: { '1': 'drop', '2': 'drop', '3': 'drop' } } });
    const out = await startRun(r, IDEA_QUOTED, NO_REVIEW_OPTS);
    expect((await resumeRun(r, out.runId, { retry: true })).status).toBe('done');
    expect((await rows(out.runId, 'tts')).map((x) => x.attempt)).toEqual([1, 2, 3, 4]);
  });

  it('verify cap: a retry that fails again in review mode suspends again', async () => {
    const r = await open({ faults: { speech: { '1': 'drop', '2': 'drop', '3': 'drop', '4': 'drop' } } });
    const out = await startRun(r, IDEA_QUOTED, REVIEW_OPTS);
    const failed = await reviewRun(r, out.runId, { decision: 'fail' });
    expect(failed).toMatchObject({ status: 'failed', next: 'retry' });
    const again = await resumeRun(r, out.runId, { retry: true });
    expect(again.status).toBe('suspended');
    expect((await reviewRun(r, out.runId, { decision: 'approve' })).status).toBe('done');
  });

  it('a take approved after a human "fail" and a retry is labelled by who verified it', async () => {
    const r = await open({ faults: { speech: { '1': 'drop', '2': 'drop' } } });
    const out = await startRun(r, IDEA_QUOTED, REVIEW_OPTS);
    await reviewRun(r, out.runId, { decision: 'fail' });
    const done = await resumeRun(r, out.runId, { retry: true });
    expect(done).toMatchObject({ status: 'done', output: { label: 'STT-verified' } });
  });

  it('shot cap: --retry makes new attempts only for the shot that failed', async () => {
    const r = await open({ env: { SHOT_CONCURRENCY: '1' }, faults: { wrongAspect: { [VIDEO]: [2, 3, 4] } } });
    const out = await startRun(r, LONG_IDEA, NO_REVIEW_OPTS);
    expect(out).toMatchObject({ status: 'failed', next: 'retry' });
    const key = (x: { shot_index: number | null; attempt: number }) => `${x.shot_index}/${x.attempt}`;
    expect((await rows(out.runId, 'video')).map(key).sort()).toEqual(['0/1', '1/1', '1/2', '1/3']);

    await open({ env: { SHOT_CONCURRENCY: '1' } });
    expect((await resumeRun(rt!, out.runId)).status).toBe('failed');
    expect(await rows(out.runId, 'video')).toHaveLength(4);
    expect((await resumeRun(rt!, out.runId, { retry: true })).status).toBe('done');
    expect((await rows(out.runId, 'video')).map(key).sort()).toEqual(['0/1', '1/1', '1/2', '1/3', '1/4']);
  });

  it('a retry budget survives a later failure: plain resume continues inside it', async () => {
    const r = await open({ faults: { wrongAspect: { [VIDEO]: [1, 2, 3, 4] } } });
    const out = await startRun(r, IDEA_QUOTED, NO_REVIEW_OPTS);
    expect(out.status).toBe('failed');
    // The retry: attempt 4 is bad again, then the key stops working at attempt 5.
    await open({ faults: { wrongAspect: { [VIDEO]: [1, 2, 3, 4] } } });
    let n = 0;
    breakSubmit(rt!, 'video', () => (++n >= 2 ? new ConfigError('HTTP 401') : null));
    expect(await resumeRun(rt!, out.runId, { retry: true })).toMatchObject({
      status: 'failed',
      next: 'resume',
    });
    await open();
    expect((await resumeRun(rt!, out.runId)).status).toBe('done');
    expect((await rows(out.runId, 'video')).map((x) => x.attempt)).toEqual([1, 2, 3, 4, 5]);
  });

  it('a failure that no retry can fix offers neither command', async () => {
    const r = await open();
    const long = `A narrator says "${Array.from({ length: 82 }, () => 'cold').join(' ')}."`;
    expect(await startRun(r, long, NO_REVIEW_OPTS)).toMatchObject({ status: 'failed', next: 'none' });
  });

  // ---------- D4: errors before a job exists ----------

  it.each(['tts', 'stt', 'video'] as const)('a wrong key at %s submit uses up no attempt', async (kind) => {
    const r = await open();
    breakSubmit(r, kind, () => new ConfigError('HTTP 401'));
    const out = await startRun(r, IDEA_QUOTED, NO_REVIEW_OPTS);
    expect(out).toMatchObject({ status: 'failed', next: 'resume' });
    for (let i = 0; i < 4; i++) {
      await open();
      breakSubmit(rt!, kind, () => new ConfigError('HTTP 401'));
      expect(await resumeRun(rt!, out.runId)).toMatchObject({ status: 'failed', next: 'resume' });
    }
    await open();
    expect((await resumeRun(rt!, out.runId)).status).toBe('done');
    const stage = kind === 'stt' ? 'verify_audio' : kind;
    expect((await rows(out.runId, stage)).map((x) => [x.attempt, x.status])).toEqual([[1, 'done']]);
  });

  it('a network outage at submit uses up no attempt', async () => {
    const r = await open();
    breakSubmit(r, 'tts', () => new TransientError('fetch failed: ENOTFOUND'));
    const out = await startRun(r, IDEA_QUOTED, NO_REVIEW_OPTS);
    expect(out).toMatchObject({ status: 'failed', next: 'resume' });
    await open();
    expect((await resumeRun(rt!, out.runId)).status).toBe('done');
    expect(await rows(out.runId, 'tts')).toHaveLength(1);
  }, 30_000);

  it.each([
    ['a wrong key', () => new ConfigError('HTTP 401')],
    ['an outage', () => new TransientError('overloaded')],
  ])('%s at the LLM uses up no attempt', async (_, error) => {
    const broken = {
      ...createMockLlm(() => null),
      generateObject: async () => {
        throw error();
      },
    };
    const r = await open({ llm: broken });
    const out = await startRun(r, IDEA_QUOTED, NO_REVIEW_OPTS);
    expect(out).toMatchObject({ status: 'failed', next: 'resume' });
    expect(await rows(out.runId, 'script')).toHaveLength(1);
    await open();
    expect((await resumeRun(rt!, out.runId)).status).toBe('done');
    expect((await rows(out.runId, 'script')).map((x) => [x.attempt, x.status])).toEqual([[1, 'done']]);
  });

  // ---------- verify_clip_audio (ADR 0016): the second STT job of a run ----------

  const secondSubmit = (error: () => Error) => {
    let n = 0;
    return () => (++n >= 2 ? error() : null);
  };

  it.each([
    ['a wrong key', () => new ConfigError('HTTP 401')],
    ['an outage', () => new TransientError('fetch failed: ENOTFOUND')],
  ])(
    '%s at the clip check fails the run; resume asks again and pays for no second clip',
    async (_, error) => {
      const r = await open();
      breakSubmit(r, 'stt', secondSubmit(error));
      const out = await startRun(r, IDEA_QUOTED, NO_REVIEW_OPTS);
      expect(out).toMatchObject({ status: 'failed', next: 'resume' });
      await open();
      expect((await resumeRun(rt!, out.runId)).status).toBe('done');
      expect(await rows(out.runId, 'video')).toHaveLength(1);
      expect((await rows(out.runId, 'verify_clip_audio')).map((x) => [x.attempt, x.status])).toEqual([
        [1, 'done'],
      ]);
    },
    30_000,
  );

  it.each([
    ['a refused request', () => new SubmitRejectedError('HTTP 422'), 'not_submitted'],
    ['a lost reply', () => new SubmitUnconfirmedError('HTTP 502'), 'unconfirmed'],
    ['an unknown error', () => new Error('strange'), 'unconfirmed'],
  ])('%s at the clip check only leaves the sound out', async (_, error, status) => {
    const r = await open();
    breakSubmit(r, 'stt', secondSubmit(error));
    const out = await startRun(r, IDEA_QUOTED, NO_REVIEW_OPTS);
    expect(out.status).toBe('done');
    expect((await rows(out.runId, 'verify_clip_audio')).map((x) => x.status)).toEqual([status]);
  });

  it.each([
    ['a job that never ends', { status: async () => 'pending' }, 'submitted'],
    [
      'an answer that cannot be read',
      {
        result: async () => {
          throw new Error('invalid output');
        },
      },
      'submitted',
    ],
  ] as const)('%s at the clip check only leaves the sound out', async (_, broken, status) => {
    const r = await open({ env: { STT_TIMEOUT_MS: '300' } });
    const providers = r.deps.providers as unknown as Record<string, (m: string) => Record<string, unknown>>;
    const original = providers.stt!.bind(providers);
    let n = 0;
    providers.stt = (model) => (++n >= 2 ? { ...original(model), ...broken } : original(model));
    const out = await startRun(r, IDEA_QUOTED, NO_REVIEW_OPTS);
    expect(out.status).toBe('done');
    expect((await rows(out.runId, 'verify_clip_audio')).map((x) => x.status)).toEqual([status]);
  });

  it('a lost reply at the clip check does not block a plain resume after another failure', async () => {
    const r = await open({ env: { SHOT_CONCURRENCY: '1' } });
    let n = 0;
    const stt = breakSubmit(r, 'stt', () => (++n >= 2 ? new SubmitUnconfirmedError('HTTP 502') : null));
    let v = 0;
    breakSubmit(r, 'video', () => (++v >= 2 ? new ConfigError('HTTP 401') : null));
    const out = await startRun(r, LONG_IDEA, NO_REVIEW_OPTS);
    expect(out).toMatchObject({ status: 'failed', next: 'resume' });
    expect(stt.accepted).toBe(1);
    await open({ env: { SHOT_CONCURRENCY: '1' } });
    expect((await resumeRun(rt!, out.runId)).status).toBe('done');
    // The lost one is not sent again; the second shot is checked as usual.
    expect((await rows(out.runId, 'verify_clip_audio')).map((x) => x.status)).toEqual([
      'unconfirmed',
      'done',
    ]);
  });

  // ---------- a loop that fails partway continues from its current state ----------

  it('resume remembers a human "regenerate" when the next submit fails', async () => {
    const r = await open({ faults: { speech: { '1': 'drop', '2': 'drop' } } });
    const out = await startRun(r, IDEA_QUOTED, REVIEW_OPTS);
    breakSubmit(r, 'tts', () => new ConfigError('HTTP 401'));
    expect(await reviewRun(r, out.runId, { decision: 'regenerate' })).toMatchObject({ next: 'resume' });
    await open();
    expect(await resumeRun(rt!, out.runId)).toMatchObject({
      status: 'done',
      output: { label: 'STT-verified' },
    });
    expect((await rows(out.runId, 'tts')).map((x) => x.attempt)).toEqual([1, 2, 3]);
  });

  it.each([1, 2])(
    'a script loop that fails partway never repeats an attempt (retries: %i)',
    async (budgets) => {
      const failAfter = (n: number) => {
        const llm = createMockLlm(() => ({ bad: 1 }));
        const original = llm.generateObject.bind(llm);
        let calls = 0;
        llm.generateObject = (async (req: never, signal?: AbortSignal) => {
          if (++calls > n) throw new ConfigError('HTTP 401');
          return original(req, signal);
        }) as typeof llm.generateObject;
        return llm;
      };
      const r = await open({ llm: budgets === 1 ? failAfter(1) : createMockLlm(() => ({ bad: 1 })) });
      const out = await startRun(r, IDEA_QUOTED, NO_REVIEW_OPTS);
      if (budgets === 2) {
        await open({ llm: failAfter(1) });
        expect(await resumeRun(rt!, out.runId, { retry: true })).toMatchObject({ next: 'resume' });
      }
      const before = (await rows(out.runId, 'script')).map((x) => x.attempt);
      await open();
      expect((await resumeRun(rt!, out.runId)).status).toBe('done');
      const after = await rows(out.runId, 'script');
      expect(after.map((x) => x.attempt)).toEqual(before);
      expect(after.at(-1)!.status).toBe('done');
    },
  );

  // ---------- D6: a lost reply ----------

  it.each(['tts', 'stt', 'video'] as const)(
    'a lost reply at %s submit is never resubmitted without --retry',
    async (kind) => {
      const r = await open();
      const first = breakSubmit(
        r,
        kind,
        () => null,
        () => new Error('socket hang up'),
      );
      const out = await startRun(r, IDEA_QUOTED, NO_REVIEW_OPTS);
      expect(out).toMatchObject({ status: 'failed', next: 'retry' });
      expect(first.accepted).toBe(1);
      expect(out.status === 'failed' && out.error).toMatch(/may have been accepted/);

      await open();
      const second = breakSubmit(rt!, kind, () => null);
      expect(await resumeRun(rt!, out.runId)).toMatchObject({ status: 'failed', next: 'retry' });
      expect(second.accepted).toBe(0);

      expect((await resumeRun(rt!, out.runId, { retry: true })).status).toBe('done');
      // One submit of the lost job; for STT also the clip check, which had not run yet.
      expect(second.accepted).toBe(kind === 'stt' ? 2 : 1);
      const stage = kind === 'stt' ? 'verify_audio' : kind;
      const [row] = await rows(out.runId, stage);
      expect(row).toMatchObject({ attempt: 1, status: 'done' });
      expect(row!.error).toMatch(/may have been accepted/);
    },
  );
});
