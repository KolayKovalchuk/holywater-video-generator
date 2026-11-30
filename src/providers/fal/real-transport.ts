import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ApiError, createFalClient } from '@fal-ai/client';
import {
  ConfigError,
  GenerationFailedError,
  SubmitRejectedError,
  SubmitUnconfirmedError,
  TransientError,
} from '../../core/errors.ts';
import type { FalTransport } from './transport.ts';

/**
 * The real fal queue through `@fal-ai/client`. A submit is one HTTP request: generateOnce decides
 * whether it may be sent again. The client's own retries stay on for polling and fetching, which
 * only read.
 */

type Phase = 'submit' | 'status' | 'result';

function detail(error: ApiError<unknown>): string {
  const body = error.body as { detail?: unknown } | undefined;
  const d = body?.detail;
  if (typeof d === 'string') return d;
  if (d !== undefined) return JSON.stringify(d).slice(0, 500);
  return error.message;
}

// Errors raised before a connection exists, so the request was never delivered. The same set that
// `@fal-ai/client` uses to decide whether it may send a polling request to its backup domain.
const CONNECTION_CODES = new Set([
  'ECONNABORTED',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
]);

function neverConnected(error: unknown): boolean {
  for (let e = error as Record<string, unknown> | undefined, i = 0; e && i < 5; i++) {
    const { code, syscall, errors } = e as { code?: unknown; syscall?: unknown; errors?: unknown };
    if (typeof code === 'string') {
      const connecting = syscall === undefined || syscall === 'connect' || syscall === 'getaddrinfo';
      return CONNECTION_CODES.has(code) && connecting;
    }
    // Node tries several addresses at once and reports one error per address.
    if (Array.isArray(errors) && errors.length > 0) return errors.every(neverConnected);
    e = e.cause as Record<string, unknown> | undefined;
  }
  return false;
}

export function classifyFalError(error: unknown, phase: Phase, endpointId: string): Error {
  if (error instanceof ApiError) {
    const status = error.status;
    const msg = `fal ${phase} ${endpointId}: HTTP ${status}: ${detail(error)}`;
    if (status === 401 || status === 403)
      return new ConfigError(`${msg}. Check FAL_KEY and the fal account's balance.`);
    if (phase === 'submit') {
      if (status === 429) return new TransientError(msg);
      // After a 5xx or a 408 nobody knows whether the job was queued. Any other 4xx means it was not.
      return status >= 500 || status === 408 ? new SubmitUnconfirmedError(msg) : new SubmitRejectedError(msg);
    }
    if (status === 429 || status === 502 || status === 503 || status === 504) return new TransientError(msg);
    if (status === 404 || status === 410) return new GenerationFailedError(msg, true);
    if (phase === 'result') {
      return status >= 500 ? new TransientError(msg) : new GenerationFailedError(msg);
    }
    return status >= 500 ? new TransientError(msg) : new Error(msg);
  }
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  if (phase === 'submit') {
    const msg = `fal submit ${endpointId}: ${text}`;
    return neverConnected(error) ? new TransientError(msg) : new SubmitUnconfirmedError(msg);
  }
  if (/fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket|network/i.test(text)) {
    return new TransientError(`fal ${phase} ${endpointId}: ${text}`);
  }
  return error instanceof Error ? error : new Error(text);
}

/** An upload creates no job, so whatever goes wrong, nothing was paid for and it may be sent again. */
function classifyUploadError(error: unknown): Error {
  if (!(error instanceof ApiError)) {
    return new TransientError(`fal upload: ${error instanceof Error ? error.message : String(error)}`);
  }
  const { status } = error;
  const msg = `fal upload: HTTP ${status}: ${detail(error)}`;
  if (status === 401 || status === 403) return new ConfigError(`${msg}. Check FAL_KEY.`);
  return status >= 500 || status === 429 || status === 408
    ? new TransientError(msg)
    : new SubmitRejectedError(msg);
}

/**
 * The client repeats a failed queue call up to 3 times, also one whose reply was lost, and its
 * `retry` option does not reach queue calls. The only thing that stops it is an aborted signal, so a
 * submit carries one that is aborted from the start, and `fetch` never sees it: the request is sent,
 * its reply is read in full, and an error is final.
 */
const NEVER_REPEAT = AbortSignal.abort();

export function createRealFalTransport(apiKey: string): FalTransport {
  const fal = createFalClient({
    credentials: apiKey,
    fetch: (url, init) => fetch(url, { ...init, signal: null }),
  });
  return {
    kind: 'real',
    async submit(endpointId, input) {
      try {
        const r = await fal.queue.submit(endpointId, { input, abortSignal: NEVER_REPEAT });
        return r.request_id;
      } catch (error) {
        throw classifyFalError(error, 'submit', endpointId);
      }
    },
    async upload(file) {
      // A File with a name: with none, the client names it after its type (`.mpeg`), which Scribe refuses.
      const audio = new File([await readFile(file)], path.basename(file), { type: 'audio/mpeg' });
      try {
        return await fal.storage.upload(audio);
      } catch (error) {
        throw classifyUploadError(error);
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
