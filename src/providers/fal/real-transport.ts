import { ApiError, createFalClient } from '@fal-ai/client';
import { ConfigError, GenerationFailedError, TransientError } from '../../core/errors.ts';
import type { FalTransport } from './transport.ts';

/**
 * The real fal queue through `@fal-ai/client`. The client's own retries are off: generateOnce owns
 * retries and backoff, so a retry policy lives in one place.
 */

type Phase = 'submit' | 'status' | 'result';

function detail(error: ApiError<unknown>): string {
  const body = error.body as { detail?: unknown } | undefined;
  const d = body?.detail;
  if (typeof d === 'string') return d;
  if (d !== undefined) return JSON.stringify(d).slice(0, 500);
  return error.message;
}

export function classifyFalError(error: unknown, phase: Phase, endpointId: string): Error {
  if (error instanceof ApiError) {
    const status = error.status;
    const msg = `fal ${phase} ${endpointId}: HTTP ${status}: ${detail(error)}`;
    if (status === 401 || status === 403) return new ConfigError(`${msg}. Check FAL_KEY.`);
    if (status === 429 || status === 502 || status === 503 || status === 504) return new TransientError(msg);
    if (phase !== 'submit' && (status === 404 || status === 410)) return new GenerationFailedError(msg, true);
    if (phase === 'result') {
      return status >= 500 ? new TransientError(msg) : new GenerationFailedError(msg);
    }
    if (status >= 500) return new TransientError(msg);
    // A 4xx on submit is a request the model rejects (a mapper bug or bad input): retrying won't help.
    return new Error(msg);
  }
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  if (/fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket|network/i.test(text)) {
    return new TransientError(`fal ${phase} ${endpointId}: ${text}`);
  }
  return error instanceof Error ? error : new Error(text);
}

export function createRealFalTransport(apiKey: string): FalTransport {
  const fal = createFalClient({ credentials: apiKey, retry: { maxRetries: 0 } });
  return {
    kind: 'real',
    async submit(endpointId, input) {
      try {
        const r = await fal.queue.submit(endpointId, { input });
        return r.request_id;
      } catch (error) {
        throw classifyFalError(error, 'submit', endpointId);
      }
    },
    async status(endpointId, requestId) {
      try {
        const s = await fal.queue.status(endpointId, { requestId });
        return s.status === 'COMPLETED' ? 'done' : 'pending';
      } catch (error) {
        throw classifyFalError(error, 'status', endpointId);
      }
    },
    async result(endpointId, requestId) {
      try {
        const r = await fal.queue.result(endpointId, { requestId });
        return r.data;
      } catch (error) {
        throw classifyFalError(error, 'result', endpointId);
      }
    },
  };
}
