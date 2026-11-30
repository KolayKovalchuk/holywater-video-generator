import { z } from 'zod';
import type { FalModelSpec } from '../fal/transport.ts';
import type { VideoRequest, VideoResult } from '../types.ts';
import { seedance2Mock } from './seedance-2.mock.ts';

/**
 * Seedance 2.0 text-to-video on fal: the video fallback (ADR 0006). Schema: ./openapi/seedance-2.json.
 * Audio is turned off (`generate_audio: false`). Duration is a string enum "4"…"15".
 * The fallback runs at 720p (ADR 0006): a resolution the model does not offer (360p) maps to 720p.
 * List price: $0.30 per second at 720p (fal, Nov 2026); other resolutions have no known price.
 */

const PRICE_PER_S: Record<string, number> = { '720p': 0.3 };
const RESOLUTIONS = ['480p', '720p', '1080p', '4k'] as const;

export const SeedanceInputSchema = z
  .object({
    prompt: z.string().min(1),
    aspect_ratio: z.literal('9:16'),
    resolution: z.enum(RESOLUTIONS),
    duration: z.enum(['4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15']),
    generate_audio: z.literal(false),
  })
  .strict();

export const SeedanceOutputSchema = z.object({ video: z.object({ url: z.string().min(1) }).passthrough() });

function seconds(req: VideoRequest): number {
  return Math.min(15, Math.max(4, Math.ceil(req.durationS)));
}

function resolution(req: VideoRequest): (typeof RESOLUTIONS)[number] {
  return (RESOLUTIONS as readonly string[]).includes(req.resolution)
    ? (req.resolution as (typeof RESOLUTIONS)[number])
    : '720p';
}

export const seedance2: FalModelSpec<VideoRequest, VideoResult> = {
  key: 'seedance-2',
  endpointId: 'bytedance/seedance-2.0/text-to-video',
  inputSchema: SeedanceInputSchema,
  toInput: (req) => ({
    prompt: req.prompt,
    aspect_ratio: req.aspectRatio,
    resolution: resolution(req),
    duration: String(seconds(req)),
    generate_audio: false,
  }),
  outputSchema: SeedanceOutputSchema,
  fromOutput: (raw) => ({
    videoUrl: SeedanceOutputSchema.parse(raw).video.url,
    durationS: null,
    width: null,
    height: null,
  }),
  estimateCost: (req) => {
    const price = PRICE_PER_S[resolution(req)];
    return price === undefined ? null : Math.round(price * seconds(req) * 1e6) / 1e6;
  },
  mock: seedance2Mock,
};
