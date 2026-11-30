import type { AnySpan } from '@mastra/core/observability';
import {
  ConfigError,
  errorMessage,
  GenerationFailedError,
  GenerationTimeoutError,
  SubmitRejectedError,
  SubmitUnconfirmedError,
  TransientError,
} from '../core/errors.ts';
import { hashOf } from '../core/hash.ts';
import type { Logger } from '../core/logger.ts';
import { backoffMs, sleep } from '../core/time.ts';
import type { JobRow, JobStage, JobsRepo, ProviderKind } from '../db/jobs.ts';
import type { QueuedProvider } from '../providers/types.ts';
import { withCallSpan } from './call-span.ts';

/**
 * generateOnce: the one wrapper every paid call goes through (ADR 0004, ADR 0005).
 *
 * - Idempotency key = hash(runId, stage, shot, attempt, model, mapped request). The same key
 *   returns the stored result instead of paying again.
 * - Queued jobs: the row is written before submit, the request_id right after it, and only then
 *   does polling start. On resume, a row with a request_id is polled, never resubmitted.
 * - A job the provider reports as failed or expired marks the row and throws GenerationFailedError;
 *   the stage's own loop decides whether to try a new attempt.
 * - An error before a job exists (wrong key, refused request, no connection) marks the row
 *   `not_submitted`. It is not a failed attempt: the same attempt submits again on resume.
 * - A lost reply to a submit marks the row `unconfirmed`. The job may exist and be paid for, so it
 *   is not submitted again until the user accepts that (`pnpm resume --retry`).
 * - Transient errors are retried with exponential backoff.
 * - A timeout throws GenerationTimeoutError and leaves the row `submitted`, so a resume re-polls it.
 */

export type JobIdentity = {
  /** The top-level run ID. Nested workflows pass it in, because their own runId can change on recovery. */
  runId: string;
  stage: JobStage;
  shotIndex: number | null;
  attempt: number;
  providerKind: ProviderKind;
  model: string;
};

/** `span`: the step's trace span. A call made without it is not traced. */
export type GenerateDeps = { jobs: JobsRepo; logger: Logger; span?: AnySpan | undefined };

export type GenerateOptions = {
  timeoutMs: number;
  pollIntervalMs: number;
  /** `--reuse-generations`: take a finished job with the same content key from any earlier run. */
  reuse: boolean;
  maxTransientRetries?: number;
  backoffBaseMs?: number;
};

/** The wait after a failed poll. A shorter poll interval must not make a run give up on an outage sooner. */
const FAILED_POLL_WAIT_MS = 2_000;

export type Generated<R> = { result: R; job: JobRow; reused: boolean };

export function jobKeys(id: JobIdentity, request: unknown): { idempotencyKey: string; contentKey: string } {
  const content = {
    stage: id.stage,
    shotIndex: id.shotIndex,
    attempt: id.attempt,
    model: id.model,
    request,
  };
  return { idempotencyKey: hashOf({ runId: id.runId, ...content }), contentKey: hashOf(content) };
}

function label(id: JobIdentity): string {
  const shot = id.shotIndex === null ? '' : ` shot ${id.shotIndex + 1}`;
  return `${id.stage}${shot} try ${id.attempt}`;
}

function unconfirmedText(what: string, cause: string): string {
  return (
    `${what}: the reply to the submit was lost, so the job may have been accepted and paid for` +
    `${cause ? ` (${cause})` : ''}. Check the provider's dashboard; a retry submits it again.`
  );
}

async function withTransientRetry<T>(
  fn: () => Promise<T>,
  opts: { retries: number; baseMs: number; logger: Logger; what: string },
): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (error) {
      if (!(error instanceof TransientError) || i >= opts.retries) throw error;
      const wait = backoffMs(i, opts.baseMs, 30_000);
      opts.logger.warn(`${opts.what}: transient error, retrying`, { in_ms: wait, error: error.message });
      await sleep(wait);
    }
  }
}

async function reuseFromEarlierRun<R>(
  deps: GenerateDeps,
  id: JobIdentity,
  request: unknown,
  keys: { idempotencyKey: string; contentKey: string },
): Promise<Generated<R> | undefined> {
  const earlier = await deps.jobs.findReusable(keys.contentKey);
  if (!earlier?.output_json) return undefined;
  const job = await deps.jobs.insert({ ...id, ...keys, input: request }, 'done', {
    request_id: earlier.request_id,
    output_json: earlier.output_json,
    reused_from: earlier.id,
  });
  deps.logger.info(`${label(id)}: reused a finished job from an earlier run`, { from: earlier.id });
  return { result: JSON.parse(earlier.output_json) as R, job, reused: true };
}

export async function generateOnceQueued<Req, Res>(
  deps: GenerateDeps,
  id: JobIdentity,
  provider: QueuedProvider<Req, Res>,
  req: Req,
  opts: GenerateOptions,
): Promise<Generated<Res>> {
  const request = provider.mapInput(req);
  const keys = jobKeys(id, request);
  const what = label(id);

  const row = await deps.jobs.findByKey(keys.idempotencyKey);
  if (row?.status === 'done' && row.output_json) {
    return { result: JSON.parse(row.output_json) as Res, job: row, reused: false };
  }
  if (row?.status === 'failed' || row?.status === 'expired') {
    throw new GenerationFailedError(
      `${what} already ${row.status}: ${row.error ?? 'no reason'}`,
      row.status === 'expired',
    );
  }
  if (row?.status === 'unconfirmed') throw new SubmitUnconfirmedError(row.error ?? unconfirmedText(what, ''));
  if (!row && opts.reuse) {
    const reused = await reuseFromEarlierRun<Res>(deps, id, request, keys);
    if (reused) return reused;
  }
  return withCallSpan(
    deps.span,
    { name: what, model: id.model, jobs: deps.jobs, idempotencyKey: keys.idempotencyKey },
    () => submitAndWait(deps, id, provider, req, opts, { request, keys, row }),
  );
}

/** Submits the job, or finds the one that was submitted before, and polls it to its end. */
async function submitAndWait<Req, Res>(
  deps: GenerateDeps,
  id: JobIdentity,
  provider: QueuedProvider<Req, Res>,
  req: Req,
  opts: GenerateOptions,
  found: {
    request: Record<string, unknown>;
    keys: { idempotencyKey: string; contentKey: string };
    row: JobRow | undefined;
  },
): Promise<Generated<Res>> {
  const { request, keys } = found;
  const retries = opts.maxTransientRetries ?? 3;
  const baseMs = opts.backoffBaseMs ?? 1_000;
  const what = label(id);
  let { row } = found;

  const started = Date.now();
  let requestId = row?.request_id ?? null;
  // A job that another process submitted was not watched from its start, so its latency is unknown.
  const resumed = requestId !== null;
  const latencyMs = () => (resumed ? null : Date.now() - started);

  if (!row) {
    row = await deps.jobs.insert({ ...id, ...keys, input: request }, 'submitting');
  } else if (row.status === 'not_submitted') {
    deps.logger.info(`${what}: submitting an attempt that was never submitted`);
    await deps.jobs.update(row.id, { status: 'submitting' });
  } else if (!requestId) {
    deps.logger.warn(
      `${what}: found a job that was being submitted when the process stopped; submitting again`,
      {
        job: row.id,
      },
    );
  }

  if (!requestId) {
    try {
      requestId = await withTransientRetry(() => provider.submit(req), {
        retries,
        baseMs,
        logger: deps.logger,
        what,
      });
    } catch (error) {
      if (
        error instanceof ConfigError ||
        error instanceof SubmitRejectedError ||
        error instanceof TransientError
      ) {
        await deps.jobs.update(row.id, { status: 'not_submitted', error: `submit: ${errorMessage(error)}` });
        throw error;
      }
      // Anything else, known or not, may have left a job behind.
      const text = unconfirmedText(what, errorMessage(error));
      await deps.jobs.update(row.id, { status: 'unconfirmed', error: text });
      throw new SubmitUnconfirmedError(text);
    }
    // A plain submit error is over; the note about a possible lost job stays with the row.
    if (row.error?.startsWith('submit: ')) await deps.jobs.update(row.id, { error: null });
    await deps.jobs.update(row.id, { request_id: requestId, status: 'submitted' });
    deps.logger.info(`${what}: submitted`, { model: id.model, request_id: requestId });
  } else {
    deps.logger.info(`${what}: polling a job submitted earlier`, { request_id: requestId });
  }

  const deadline = Date.now() + opts.timeoutMs;
  let transientInARow = 0;
  for (;;) {
    let state: 'pending' | 'done';
    let wait = opts.pollIntervalMs;
    try {
      state = await provider.status(requestId);
      transientInARow = 0;
    } catch (error) {
      if (error instanceof GenerationFailedError) {
        await deps.jobs.update(row.id, {
          status: error.expired ? 'expired' : 'failed',
          error: error.message,
          latency_ms: latencyMs(),
        });
        throw error;
      }
      if (!(error instanceof TransientError) || transientInARow >= 10) throw error;
      transientInARow++;
      wait = Math.max(wait, FAILED_POLL_WAIT_MS);
      state = 'pending';
    }
    if (state === 'done') break;
    if (Date.now() > deadline) {
      throw new GenerationTimeoutError(
        `${what}: no result after ${Math.round(opts.timeoutMs / 1000)} s (request_id ${requestId}); ` +
          'the job may still finish, and `pnpm resume` polls it again',
      );
    }
    await sleep(wait);
  }

  let result: Res;
  try {
    result = await withTransientRetry(() => provider.result(requestId, req), {
      retries,
      baseMs,
      logger: deps.logger,
      what,
    });
  } catch (error) {
    // A result that still errors after the retries counts as a failed attempt.
    const failed =
      error instanceof TransientError
        ? new GenerationFailedError(`${what}: result kept failing: ${error.message}`)
        : error;
    if (failed instanceof GenerationFailedError) {
      await deps.jobs.update(row.id, {
        status: failed.expired ? 'expired' : 'failed',
        error: failed.message,
        latency_ms: latencyMs(),
      });
    }
    throw failed;
  }

  await deps.jobs.update(row.id, {
    status: 'done',
    output_json: JSON.stringify(result),
    latency_ms: latencyMs(),
  });
  deps.logger.info(`${what}: done`, { latency_ms: latencyMs() ?? undefined });
  const finished = (await deps.jobs.findByKey(keys.idempotencyKey)) ?? row;
  return { result, job: finished, reused: false };
}

/** Synchronous paid calls (the LLM): no request_id, but still one generation_jobs row per attempt. */
export async function generateOnceSync<R>(
  deps: GenerateDeps,
  id: JobIdentity,
  request: unknown,
  call: (signal: AbortSignal, span: AnySpan | undefined) => Promise<R>,
  opts: Pick<GenerateOptions, 'timeoutMs' | 'reuse'>,
): Promise<Generated<R>> {
  const keys = jobKeys(id, request);
  const what = label(id);
  const row = await deps.jobs.findByKey(keys.idempotencyKey);
  if (row?.status === 'done' && row.output_json) {
    return { result: JSON.parse(row.output_json) as R, job: row, reused: false };
  }
  if (row?.status === 'failed') {
    throw new GenerationFailedError(`${what} already failed: ${row.error ?? 'no reason'}`);
  }
  if (!row && opts.reuse) {
    const reused = await reuseFromEarlierRun<R>(deps, id, request, keys);
    if (reused) return reused;
  }
  const job = row ?? (await deps.jobs.insert({ ...id, ...keys, input: request }, 'submitting'));
  return withCallSpan(
    deps.span,
    { name: what, model: id.model, jobs: deps.jobs, idempotencyKey: keys.idempotencyKey },
    (span) => callOnce(deps, what, job, (signal) => call(signal, span), opts.timeoutMs),
  );
}

async function callOnce<R>(
  deps: GenerateDeps,
  what: string,
  row: JobRow,
  call: (signal: AbortSignal) => Promise<R>,
  timeoutMs: number,
): Promise<Generated<R>> {
  const started = Date.now();
  try {
    const result = await call(AbortSignal.timeout(timeoutMs));
    await deps.jobs.update(row.id, {
      status: 'done',
      error: null,
      output_json: JSON.stringify(result),
      latency_ms: Date.now() - started,
    });
    deps.logger.info(`${what}: done`, { latency_ms: Date.now() - started });
    const finished = (await deps.jobs.findByKey(row.idempotency_key)) ?? row;
    return { result, job: finished, reused: false };
  } catch (error) {
    const noAnswer = error instanceof ConfigError || error instanceof TransientError;
    await deps.jobs.update(row.id, {
      status: noAnswer ? 'not_submitted' : 'failed',
      error: errorMessage(error),
      latency_ms: Date.now() - started,
    });
    throw error;
  }
}
