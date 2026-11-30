import { z } from 'zod';
import type { FalModelSpec } from '../fal/transport.ts';
import type { TtsRequest, TtsResult } from '../types.ts';
import { elevenMultilingualV2Mock } from './eleven-multilingual-v2.mock.ts';

/**
 * Eleven Multilingual v2 on fal: the TTS fallback (ADR 0008). Schema: ./openapi/eleven-multilingual-v2.json.
 * The voice ID must be an ElevenLabs voice name (e.g. "Rachel"), so switching to this model means
 * setting TTS_VOICE_ID too. fal lists no price for it, so the cost estimate is null.
 * The model reports no duration; the probe of the downloaded take gives it.
 */

export const ElevenInputSchema = z
  .object({
    text: z.string().min(1),
    voice: z.string(),
    stability: z.number().min(0).max(1),
    similarity_boost: z.number().min(0).max(1),
    style: z.number().min(0).max(1),
    speed: z.number().min(0.7).max(1.2),
    language_code: z.string(),
    apply_text_normalization: z.enum(['auto', 'on', 'off']),
    timestamps: z.boolean(),
  })
  .strict();

export const ElevenOutputSchema = z.object({ audio: z.object({ url: z.string().min(1) }).passthrough() });

export const elevenMultilingualV2: FalModelSpec<TtsRequest, TtsResult> = {
  key: 'eleven-multilingual-v2',
  endpointId: 'fal-ai/elevenlabs/tts/multilingual-v2',
  inputSchema: ElevenInputSchema,
  toInput: (req) => ({
    text: req.text,
    voice: req.voice.voiceId,
    // High stability: the same voice across takes matters more than expressiveness here.
    stability: 0.75,
    similarity_boost: 0.75,
    style: 0,
    speed: Math.min(1.2, Math.max(0.7, req.voice.speed)),
    language_code: 'en',
    apply_text_normalization: req.voice.englishNormalization ? 'on' : 'auto',
    timestamps: false,
  }),
  outputSchema: ElevenOutputSchema,
  fromOutput: (raw) => ({ audioUrl: ElevenOutputSchema.parse(raw).audio.url, durationS: null }),
  estimateCost: () => null,
  mock: elevenMultilingualV2Mock,
};
