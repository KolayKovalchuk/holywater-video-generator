import { z } from 'zod';
import type { FalModelSpec } from '../fal/transport.ts';
import type { TtsRequest, TtsResult } from '../types.ts';
import { minimaxSpeech02HdMock } from './minimax-speech-02-hd.mock.ts';

/**
 * MiniMax Speech-02 HD on fal (ADR 0008). Input and output follow the fal OpenAPI schema saved in
 * ./openapi/minimax-speech-02-hd.json.
 * List price: $0.10 per 1,000 characters (fal, Nov 2026).
 */

const EMOTIONS = ['happy', 'sad', 'angry', 'fearful', 'disgusted', 'surprised', 'neutral'] as const;

export const MinimaxInputSchema = z
  .object({
    text: z.string().min(1).max(5000),
    voice_setting: z.object({
      voice_id: z.string(),
      speed: z.number().min(0.5).max(2),
      vol: z.number().min(0.01).max(10),
      pitch: z.number().int().min(-12).max(12),
      emotion: z.enum(EMOTIONS).optional(),
      english_normalization: z.boolean(),
    }),
    audio_setting: z.object({
      format: z.enum(['mp3', 'pcm', 'flac']),
      sample_rate: z.union([z.literal(32000), z.literal(44100)]),
      bitrate: z.union([z.literal(128000), z.literal(256000)]),
      channel: z.union([z.literal(1), z.literal(2)]),
    }),
    output_format: z.literal('url'),
  })
  .strict();

const FileSchema = z.object({ url: z.string().min(1) }).passthrough();
export const MinimaxOutputSchema = z.object({
  audio: FileSchema,
  duration_ms: z.number().int().nonnegative(),
});

export const minimaxSpeech02Hd: FalModelSpec<TtsRequest, TtsResult> = {
  key: 'minimax-speech-02-hd',
  endpointId: 'fal-ai/minimax/speech-02-hd',
  inputSchema: MinimaxInputSchema,
  toInput: (req) => ({
    text: req.text,
    voice_setting: {
      voice_id: req.voice.voiceId,
      speed: req.voice.speed,
      vol: 1,
      pitch: 0,
      // An emotion outside the list fails the input schema, so a typo in TTS_EMOTION is not ignored.
      ...(req.voice.emotion ? { emotion: req.voice.emotion } : {}),
      english_normalization: req.voice.englishNormalization,
    },
    audio_setting: { format: 'mp3', sample_rate: 44100, bitrate: 128000, channel: 1 },
    // The default is hex-encoded audio in the response body; a URL can go straight to STT.
    output_format: 'url',
  }),
  outputSchema: MinimaxOutputSchema,
  fromOutput: (raw) => {
    const out = MinimaxOutputSchema.parse(raw);
    return { audioUrl: out.audio.url, durationS: out.duration_ms / 1000 };
  },
  estimateCost: (req) => Math.round((req.text.length / 1000) * 0.1 * 1e6) / 1e6,
  mock: minimaxSpeech02HdMock,
};
