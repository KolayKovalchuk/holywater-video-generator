import { type AnySpan, SpanType } from '@mastra/core/observability';
import type { JobsRepo } from '../db/jobs.ts';

/**
 * One trace span per paid call, under the step that makes it (ADR 0017). The step's own span says
 * "success" for a failed attempt, because the step hands the failure to its loop. The job's row stays
 * the only record of the call: the span holds its ID and the status it ended with.
 */
export async function withCallSpan<T>(
  parent: AnySpan | undefined,
  call: { name: string; model: string; jobs: JobsRepo; idempotencyKey: string },
  fn: (span: AnySpan | undefined) => Promise<T>,
): Promise<T> {
  const span = parent?.createChildSpan({
    type: SpanType.GENERIC,
    name: call.name,
    metadata: { model: call.model },
  });
  if (!span) return fn(undefined);
  // Tracing must never fail a call that was paid for.
  const job = async () => {
    const row = await call.jobs.findByKey(call.idempotencyKey).catch(() => undefined);
    return { job_id: row?.id ?? null, status: row?.status ?? null };
  };
  let result: T;
  try {
    result = await fn(span);
  } catch (error) {
    span.error({
      error: error instanceof Error ? error : new Error(String(error)),
      metadata: await job(),
    });
    throw error;
  }
  span.end({ metadata: await job() });
  return result;
}
