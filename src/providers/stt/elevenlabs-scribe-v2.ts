import { z } from 'zod';
import type { FalModelSpec } from '../fal/transport.ts';
import type { SttRequest, SttResult } from '../types.ts';
import { elevenlabsScribeV2Mock } from './elevenlabs-scribe-v2.mock.ts';

/**
 * ElevenLabs Scribe v2 on fal (ADR 0010). Schema: ./openapi/elevenlabs-scribe-v2.json.
 * The request carries the audio URL and fixed settings only: no prompt, context or `keyterms`.
 * Language is set, audio-event tags and diarization are off.
 * List price: $0.008 per minute of audio (fal, Nov 2026); keyterms would add 30% and are never sent.
 */

export const ScribeInputSchema = z
  .object({
    audio_url: z.string().min(1),
    language_code: z.string().min(2),
    tag_audio_events: z.literal(false),
    diarize: z.literal(false),
  })
  .strict();

const ScribeWordSchema = z.object({
  text: z.string(),
  type: z.string(),
  start: z.number().nullable().optional(),
  end: z.number().nullable().optional(),
});
export const ScribeOutputSchema = z.object({
  text: z.string(),
  language_code: z.string(),
  words: z.array(ScribeWordSchema),
});

export function mapScribeOutput(raw: unknown): SttResult {
  const out = ScribeOutputSchema.parse(raw);
  const words = out.words
    .filter((w) => w.type === 'word' && w.text.trim().length > 0)
    .map((w) => ({ text: w.text.trim(), start: w.start ?? 0, end: w.end ?? w.start ?? 0 }));
  return { transcript: words.map((w) => w.text).join(' '), words };
}

export const elevenlabsScribeV2: FalModelSpec<SttRequest, SttResult> = {
  key: 'elevenlabs-scribe-v2',
  endpointId: 'fal-ai/elevenlabs/speech-to-text/scribe-v2',
  inputSchema: ScribeInputSchema,
  toInput: (req) => ({
    audio_url: req.audioUrl,
    language_code: req.language,
    tag_audio_events: false,
    diarize: false,
  }),
  outputSchema: ScribeOutputSchema,
  fromOutput: (raw) => mapScribeOutput(raw),
  estimateCost: (req) => Math.round((req.audioDurationS / 60) * 0.008 * 1e6) / 1e6,
  mock: elevenlabsScribeV2Mock,
};
