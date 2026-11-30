import { z } from 'zod';
import type { FalModelSpec } from '../fal/transport.ts';
import type { SttRequest, SttResult } from '../types.ts';
import { whisperLargeV3Mock } from './whisper-large-v3.mock.ts';

/**
 * Whisper large-v3 on fal (`fal-ai/whisper`): the STT fallback (ADR 0010). Schema: ./openapi/whisper-large-v3.json.
 * `prompt` is sent empty on purpose: a prompt would pull the transcript toward the line.
 * Word-level chunks give the subtitle timings. fal lists no price for it, so the cost estimate is null.
 */

export const WhisperInputSchema = z
  .object({
    audio_url: z.string().min(1),
    task: z.literal('transcribe'),
    language: z.string().min(2),
    chunk_level: z.literal('word'),
    diarize: z.literal(false),
    prompt: z.literal(''),
  })
  .strict();

export const WhisperOutputSchema = z.object({
  text: z.string(),
  chunks: z
    .array(z.object({ timestamp: z.tuple([z.number().nullable(), z.number().nullable()]), text: z.string() }))
    .nullable()
    .optional(),
});

export function mapWhisperOutput(raw: unknown): SttResult {
  const out = WhisperOutputSchema.parse(raw);
  const words = (out.chunks ?? [])
    .map((c) => ({
      text: c.text.trim(),
      start: c.timestamp[0] ?? 0,
      end: c.timestamp[1] ?? c.timestamp[0] ?? 0,
    }))
    .filter((w) => w.text.length > 0);
  return { transcript: out.text.trim(), words };
}

export const whisperLargeV3: FalModelSpec<SttRequest, SttResult> = {
  key: 'whisper-large-v3',
  endpointId: 'fal-ai/whisper',
  inputSchema: WhisperInputSchema,
  toInput: (req) => ({
    audio_url: req.audioUrl,
    task: 'transcribe',
    language: req.language,
    chunk_level: 'word',
    diarize: false,
    prompt: '',
  }),
  outputSchema: WhisperOutputSchema,
  fromOutput: (raw) => mapWhisperOutput(raw),
  estimateCost: () => null,
  mock: whisperLargeV3Mock,
};
