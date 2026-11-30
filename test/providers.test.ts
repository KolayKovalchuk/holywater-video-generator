import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ApiError } from '@fal-ai/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ConfigError,
  GenerationFailedError,
  SubmitRejectedError,
  SubmitUnconfirmedError,
  TransientError,
} from '../src/core/errors.ts';
import { classifyFalError } from '../src/providers/fal/real-transport.ts';
import type { FalModelSpec } from '../src/providers/fal/transport.ts';
import { createMockProviders } from '../src/providers/index.ts';
import { STT_MODELS } from '../src/providers/stt/registry.ts';
import { TTS_MODELS } from '../src/providers/tts/registry.ts';
import type { SttRequest, TtsRequest, VideoRequest } from '../src/providers/types.ts';
import { VIDEO_MODELS } from '../src/providers/video/registry.ts';
import { cleanup, tempDir } from './helpers.ts';
import { falSchemas, type OpenApi, validate } from './openapi-check.ts';

/**
 * Every model's input mapper is checked against the model's fal OpenAPI schema saved in the repo,
 * and its output mapper against the output its mock returns (one mock per model, next to its mapper).
 */

const ROOT = path.join(import.meta.dirname, '..', 'src', 'providers');

function openapi(kind: string, key: string): OpenApi {
  return JSON.parse(readFileSync(path.join(ROOT, kind, 'openapi', `${key}.json`), 'utf8')) as OpenApi;
}

const LINE = 'We were never partners, Jack.';
const ttsReq: TtsRequest = {
  text: LINE,
  voice: { voiceId: 'Wise_Woman', speed: 1, emotion: 'neutral', englishNormalization: true },
};
const sttReq: SttRequest = { audioUrl: 'https://example.com/take.mp3', language: 'en', audioDurationS: 4 };
const videoReqs: VideoRequest[] = [
  { prompt: 'A rainy street at night.', durationS: 8, resolution: '360p', aspectRatio: '9:16' },
  { prompt: 'A rainy street at night.', durationS: 15, resolution: '1080p', aspectRatio: '9:16' },
  { prompt: 'A rainy street at night.', durationS: 3, resolution: '720p', aspectRatio: '9:16' },
];

const families: { kind: string; models: Record<string, FalModelSpec<unknown, unknown>>; reqs: unknown[] }[] =
  [
    { kind: 'tts', models: TTS_MODELS as Record<string, FalModelSpec<unknown, unknown>>, reqs: [ttsReq] },
    { kind: 'stt', models: STT_MODELS as Record<string, FalModelSpec<unknown, unknown>>, reqs: [sttReq] },
    {
      kind: 'video',
      models: VIDEO_MODELS as Record<string, FalModelSpec<unknown, unknown>>,
      reqs: videoReqs,
    },
  ];

describe('input mappers match the fal OpenAPI schemas', () => {
  for (const { kind, models, reqs } of families) {
    for (const spec of Object.values(models)) {
      it(`${kind}: ${spec.key}`, () => {
        const api = openapi(kind, spec.key);
        const { input } = falSchemas(api);
        for (const req of reqs) {
          const mapped = spec.inputSchema.parse(spec.toInput(req));
          expect(validate(api, input, mapped)).toEqual([]);
        }
      });
    }
  }
});

describe('STT requests never carry the line (ADR 0010)', () => {
  for (const spec of Object.values(STT_MODELS)) {
    it(spec.key, () => {
      const mapped = spec.toInput(sttReq);
      const text = JSON.stringify(mapped).toLowerCase();
      expect(text).not.toContain('partners');
      expect(Object.keys(mapped)).not.toEqual(expect.arrayContaining(['keyterms']));
      expect(Object.keys(mapped)).not.toEqual(expect.arrayContaining(['context']));
      if ('prompt' in mapped) expect(mapped.prompt).toBe('');
      if ('tag_audio_events' in mapped) expect(mapped.tag_audio_events).toBe(false);
      expect(mapped.language_code ?? mapped.language).toBe('en');
    });
  }
});

describe('video requests turn audio off where the model allows it', () => {
  it('seedance-2 sends generate_audio: false', () => {
    expect(VIDEO_MODELS['seedance-2']!.toInput(videoReqs[0]!)).toMatchObject({ generate_audio: false });
  });
  it('gemini-omni-flash-1.2 has no audio switch in its schema', () => {
    const api = openapi('video', 'gemini-omni-flash-1.2');
    const props = Object.keys((falSchemas(api).input as { properties: object }).properties);
    expect(props.some((p) => /audio/.test(p))).toBe(false);
  });
});

describe('output mappers read each mock output', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await tempDir('hw-prov-');
  });
  afterAll(async () => cleanup(dir));

  it('runs every model through the fake fal queue: TTS → STT, and video', async () => {
    const p = createMockProviders({ dir });
    for (const ttsKey of Object.keys(TTS_MODELS)) {
      const tts = p.tts(ttsKey);
      const id = await tts.submit(ttsReq);
      expect(await tts.status(id)).toBe('done');
      const take = await tts.result(id, ttsReq);
      expect(take.audioUrl).toMatch(/^file:/);
      for (const sttKey of Object.keys(STT_MODELS)) {
        const stt = p.stt(sttKey);
        const req = { ...sttReq, audioUrl: take.audioUrl };
        const sid = await stt.submit(req);
        const heard = await stt.result(sid, req);
        expect(heard.transcript.replace(/\s+/g, ' ')).toBe(LINE);
        expect(heard.words.length).toBe(LINE.split(' ').length);
        // Audio events (Scribe's "(breath)") are dropped by the output mapper.
        expect(heard.words.every((w) => !w.text.startsWith('('))).toBe(true);
        expect(heard.words.every((w) => w.end >= w.start)).toBe(true);
      }
    }
    for (const videoKey of Object.keys(VIDEO_MODELS)) {
      const video = p.video(videoKey);
      const req = videoReqs[0]!;
      const id = await video.submit(req);
      const clip = await video.result(id, req);
      expect(clip.videoUrl).toMatch(/^file:.*\.mp4$/);
    }
  });

  it('mock jobs cost $0 and are recorded as mock:<model>', () => {
    const p = createMockProviders({ dir });
    const tts = p.tts('minimax-speech-02-hd');
    expect(tts.model).toBe('mock:minimax-speech-02-hd');
    expect(tts.estimateCost(ttsReq, { audioUrl: 'x', durationS: 1 })).toBe(0);
  });
});

describe('list-price estimates', () => {
  it('prices known models and returns null for unknown prices', () => {
    expect(
      TTS_MODELS['minimax-speech-02-hd']!.estimateCost(ttsReq, { audioUrl: '', durationS: 2 }),
    ).toBeCloseTo((LINE.length / 1000) * 0.1);
    expect(
      STT_MODELS['elevenlabs-scribe-v2']!.estimateCost(sttReq, { transcript: '', words: [] }),
    ).toBeCloseTo((4 / 60) * 0.008);
    const gemini = VIDEO_MODELS['gemini-omni-flash-1.2']!;
    expect(
      gemini.estimateCost(videoReqs[0]!, { videoUrl: '', durationS: null, width: null, height: null }),
    ).toBeCloseTo(8 * 0.0273);
    expect(STT_MODELS['whisper-large-v3']!.estimateCost(sttReq, { transcript: '', words: [] })).toBeNull();
  });
});

describe('fal error classification', () => {
  const api = (status: number) => new ApiError({ message: 'x', status, body: { detail: 'nope' } });
  it('maps statuses to retry decisions', () => {
    expect(classifyFalError(api(429), 'submit', 'e')).toBeInstanceOf(TransientError);
    expect(classifyFalError(api(503), 'status', 'e')).toBeInstanceOf(TransientError);
    expect(classifyFalError(api(401), 'submit', 'e')).toBeInstanceOf(ConfigError);
    expect(classifyFalError(api(404), 'result', 'e')).toBeInstanceOf(GenerationFailedError);
    expect((classifyFalError(api(404), 'result', 'e') as GenerationFailedError).expired).toBe(true);
    expect(classifyFalError(api(422), 'result', 'e')).toBeInstanceOf(GenerationFailedError);
    expect(classifyFalError(api(422), 'submit', 'e')).toBeInstanceOf(SubmitRejectedError);
    expect(classifyFalError(new TypeError('fetch failed'), 'status', 'e')).toBeInstanceOf(TransientError);
  });

  const network = (cause: Record<string, unknown>) => new TypeError('fetch failed', { cause });
  it.each([408, 500, 502, 503, 504])('a submit answered with %i may have been accepted (D6)', (status) => {
    expect(classifyFalError(api(status), 'submit', 'e')).toBeInstanceOf(SubmitUnconfirmedError);
    // Polling is free to repeat, so the same status stays a retry there.
    if (status >= 502) expect(classifyFalError(api(status), 'status', 'e')).toBeInstanceOf(TransientError);
  });
  it.each([
    { code: 'ECONNRESET', syscall: 'read' },
    { code: 'ETIMEDOUT', syscall: 'read' },
    { code: 'UND_ERR_SOCKET' },
    { code: 'UND_ERR_HEADERS_TIMEOUT' },
    {},
  ])('a submit cut off after connecting may have been accepted (D6): %o', (cause) => {
    expect(classifyFalError(network(cause), 'submit', 'e')).toBeInstanceOf(SubmitUnconfirmedError);
  });
  it.each([
    { code: 'ENOTFOUND', syscall: 'getaddrinfo' },
    { code: 'ECONNREFUSED', syscall: 'connect' },
    { code: 'ETIMEDOUT', syscall: 'connect' },
    { code: 'UND_ERR_CONNECT_TIMEOUT' },
  ])('a submit that never connected is safe to retry: %o', (cause) => {
    expect(classifyFalError(network(cause), 'submit', 'e')).toBeInstanceOf(TransientError);
  });
});
