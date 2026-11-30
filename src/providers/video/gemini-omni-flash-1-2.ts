import { z } from 'zod';
import type { FalModelSpec } from '../fal/transport.ts';
import type { VideoRequest, VideoResult } from '../types.ts';
import { geminiOmniFlash12Mock } from './gemini-omni-flash-1-2.mock.ts';

/**
 * Gemini Omni Flash 1.2 text-to-video on fal (ADR 0006). Schema: ./openapi/gemini-omni-flash-1.2.json.
 * The endpoint has no audio switch, so the clip always has its own audio; `assemble` drops it.
 * List prices per second of output (fal, Nov 2026): 360p $0.0273, 720p $0.0819, 1080p $0.1229, 4k $0.2457.
 */

const PRICE_PER_S: Record<string, number> = { '360p': 0.0273, '720p': 0.0819, '1080p': 0.1229, '4k': 0.2457 };

export const GeminiOmniFlashInputSchema = z
  .object({
    prompt: z.string().min(1).max(20_000),
    aspect_ratio: z.literal('9:16'),
    resolution: z.enum(['360p', '720p', '1080p', '4k']),
    duration: z.number().int().min(3).max(15),
  })
  .strict();

export const GeminiOmniFlashOutputSchema = z.object({
  video: z.object({ url: z.string().min(1) }).passthrough(),
});

export const geminiOmniFlash12: FalModelSpec<VideoRequest, VideoResult> = {
  key: 'gemini-omni-flash-1.2',
  endpointId: 'google/gemini-omni-flash/v1.2/text-to-video',
  inputSchema: GeminiOmniFlashInputSchema,
  toInput: (req) => ({
    prompt: req.prompt,
    aspect_ratio: req.aspectRatio,
    resolution: req.resolution,
    duration: Math.min(15, Math.max(3, Math.ceil(req.durationS))),
  }),
  outputSchema: GeminiOmniFlashOutputSchema,
  fromOutput: (raw) => ({
    videoUrl: GeminiOmniFlashOutputSchema.parse(raw).video.url,
    durationS: null,
    width: null,
    height: null,
  }),
  estimateCost: (req) => {
    const price = PRICE_PER_S[req.resolution];
    const seconds = Math.min(15, Math.max(3, Math.ceil(req.durationS)));
    return price === undefined ? null : Math.round(price * seconds * 1e6) / 1e6;
  },
  mock: geminiOmniFlash12Mock,
};
