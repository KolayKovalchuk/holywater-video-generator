import { writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ConfigError,
  SubmitRejectedError,
  SubmitUnconfirmedError,
  TransientError,
} from '../src/core/errors.ts';
import { silentLogger } from '../src/core/logger.ts';
import { openDb } from '../src/db/db.ts';
import { JobsRepo } from '../src/db/jobs.ts';
import { generateOnceQueued, type JobIdentity } from '../src/generation/generate-once.ts';
import { createRealFalTransport } from '../src/providers/fal/real-transport.ts';
import { falProvider } from '../src/providers/fal/transport.ts';
import { VIDEO_MODELS } from '../src/providers/video/registry.ts';
import { cleanup, tempDir } from './helpers.ts';

/**
 * The real fal client against a stubbed network. Its queue calls repeat a failed request on their
 * own, so a submit whose reply is lost would create a second paid job that nobody asked for.
 */

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const accepted = () => json(200, { request_id: 'req-1', status: 'IN_QUEUE' });
const network = (cause: Record<string, unknown>) =>
  new TypeError('fetch failed', { cause: Object.assign(new Error('x'), cause) });

/** A reply that is cut off after its headers: fal has accepted the job. */
const cutOff = () =>
  new Response(
    new ReadableStream({
      pull(controller) {
        controller.error(new TypeError('terminated', { cause: { code: 'UND_ERR_SOCKET' } }));
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );

type Sent = { url: string; init: RequestInit };

/** Answers the n-th request with the n-th reply, and the rest with the last one. */
function stubNetwork(...replies: (() => Response)[]): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal('fetch', async (url: unknown, init: RequestInit) => {
    // Like the real fetch: with an aborted signal nothing is sent.
    init.signal?.throwIfAborted();
    sent.push({ url: String(url), init });
    return replies[Math.min(sent.length, replies.length) - 1]!();
  });
  return sent;
}
const fails = (error: Error) => () => {
  throw error;
};
const submits = (sent: Sent[]) => sent.filter((s) => s.init.method === 'POST');

beforeEach(() => {
  // No test here may reach fal, whatever the client does with fetch.
  vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(() => {
    throw new Error('network is blocked in tests');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a fal submit is one HTTP request', () => {
  it.each([
    ['HTTP 429', () => json(429, { detail: 'slow down' }), TransientError],
    ['HTTP 500', () => json(500, { detail: 'x' }), SubmitUnconfirmedError],
    ['HTTP 502', () => json(502, { detail: 'x' }), SubmitUnconfirmedError],
    ['HTTP 503', () => json(503, { detail: 'x' }), SubmitUnconfirmedError],
    ['HTTP 504', () => json(504, { detail: 'x' }), SubmitUnconfirmedError],
    ['a refused connection', fails(network({ code: 'ECONNREFUSED', syscall: 'connect' })), TransientError],
    ['a reset connection', fails(network({ code: 'ECONNRESET', syscall: 'read' })), SubmitUnconfirmedError],
    ['a timeout after sending', fails(network({ code: 'UND_ERR_HEADERS_TIMEOUT' })), SubmitUnconfirmedError],
    ['a fetch error with no code', fails(new TypeError('fetch failed')), SubmitUnconfirmedError],
    ['a reply cut off while it is read', cutOff, SubmitUnconfirmedError],
  ])('%s', async (_, reply, type) => {
    const sent = stubNetwork(reply);
    const error = await createRealFalTransport('key')
      .submit('a/b', {})
      .catch((e: unknown) => e);
    expect(sent).toHaveLength(1);
    expect(error).toBeInstanceOf(type);
  });

  it("keeps fal's reason in the error", async () => {
    stubNetwork(() => json(503, { detail: 'no runner' }));
    const submit = createRealFalTransport('key').submit('a/b', {});
    await expect(submit).rejects.toThrow('HTTP 503: no runner');
  });

  it('sends the input and the key, and returns the request_id', async () => {
    const sent = stubNetwork(accepted);
    expect(await createRealFalTransport('key').submit('a/b', { prompt: 'p' })).toBe('req-1');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe('https://queue.fal.run/a/b');
    expect(JSON.parse(String(sent[0]!.init.body))).toEqual({ prompt: 'p' });
    expect(new Headers(sent[0]!.init.headers).get('authorization')).toBe('Key key');
  });
});

describe('a fal upload', () => {
  let dir: string;
  let file: string;
  beforeEach(async () => {
    dir = await tempDir('hw-upload-');
    file = path.join(dir, 'shot-1-try-1.mp3');
    await writeFile(file, 'sound');
  });
  afterEach(async () => cleanup(dir));
  const upload = () => createRealFalTransport('key').upload(file, 'https://cdn.example/clip.mp4');

  it('sends the file under its .mp3 name and returns its URL', async () => {
    const urls = { upload_url: 'https://put.example/x', file_url: 'https://cdn.example/x.mp3' };
    const sent = stubNetwork(
      () => json(200, urls),
      () => json(200, {}),
    );
    expect(await upload()).toBe(urls.file_url);
    expect(JSON.parse(String(sent[0]!.init.body))).toEqual({
      content_type: 'audio/mpeg',
      file_name: 'shot-1-try-1.mp3',
    });
    expect(sent[1]!.url).toBe(urls.upload_url);
    expect(await (sent[1]!.init.body as unknown as Blob).text()).toBe('sound');
  });

  it.each([
    [401, ConfigError],
    [422, SubmitRejectedError],
    [500, TransientError],
  ])('HTTP %i is never a lost reply, because no job exists yet', async (status, type) => {
    stubNetwork(() => json(status, { detail: 'x' }));
    await expect(upload()).rejects.toBeInstanceOf(type);
  });

  it('a dropped connection is transient', async () => {
    stubNetwork(fails(network({ code: 'ECONNRESET', syscall: 'read' })));
    await expect(upload()).rejects.toBeInstanceOf(TransientError);
  });
});

describe('generateOnce over the real fal client', () => {
  let dir: string;
  let jobs: JobsRepo;
  beforeEach(async () => {
    dir = await tempDir('hw-submit-');
    jobs = new JobsRepo(await openDb(`file:${path.join(dir, 'db.sqlite')}`));
  });
  afterEach(async () => {
    jobs.db.close();
    await cleanup(dir);
  });

  const generate = () => {
    const video = falProvider(VIDEO_MODELS['gemini-omni-flash-1.2']!, createRealFalTransport('key'));
    const id: JobIdentity = {
      runId: 'run-1',
      stage: 'video',
      shotIndex: 0,
      attempt: 1,
      providerKind: 'video',
      model: video.model,
    };
    return generateOnceQueued(
      { jobs, logger: silentLogger },
      id,
      video,
      { prompt: 'A rainy street.', durationS: 8, resolution: '360p', aspectRatio: '9:16' },
      { timeoutMs: 5_000, pollIntervalMs: 1, reuse: false, backoffBaseMs: 1 },
    );
  };
  const done = () => json(200, { status: 'COMPLETED', video: { url: 'https://cdn.example/v.mp4' } });

  it('a lost reply never makes a second job, also on resume', async () => {
    const sent = stubNetwork(() => json(502, { detail: 'bad gateway' }), accepted, done);
    await expect(generate()).rejects.toBeInstanceOf(SubmitUnconfirmedError);
    await expect(generate()).rejects.toBeInstanceOf(SubmitUnconfirmedError);
    expect(submits(sent)).toHaveLength(1);
    expect((await jobs.listByRun('run-1')).map((r) => r.status)).toEqual(['unconfirmed']);
  });

  it('a 429 creates no job, so generateOnce submits again', async () => {
    const sent = stubNetwork(() => json(429, { detail: 'slow down' }), accepted, done);
    expect((await generate()).result.videoUrl).toBe('https://cdn.example/v.mp4');
    expect(submits(sent)).toHaveLength(2);
  });

  it('a 429 that stays uses the retries of generateOnce and no others', async () => {
    const sent = stubNetwork(() => json(429, { detail: 'slow down' }));
    await expect(generate()).rejects.toBeInstanceOf(TransientError);
    expect(submits(sent)).toHaveLength(4);
    expect((await jobs.listByRun('run-1')).map((r) => r.status)).toEqual(['not_submitted']);
  });

  it('polling still survives a short outage', async () => {
    const sent = stubNetwork(accepted, () => json(503, { detail: 'x' }), done);
    expect((await generate()).job.status).toBe('done');
    expect(submits(sent)).toHaveLength(1);
  });
});
