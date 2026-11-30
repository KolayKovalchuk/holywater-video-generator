import { writeMockClip } from '../fal/mock-media.ts';
import type { MockResponder } from '../fal/transport.ts';

/** Answers like fal's Seedance 2.0: `{ video: { url }, seed }`. */
export const seedance2Mock: MockResponder = async (input, ctx) => {
  const clip = await writeMockClip(ctx.filesDir, ctx.requestId, {
    durationS: Number(input.duration ?? 5),
    resolution: String(input.resolution ?? '480p'),
    wrongAspect: ctx.wrongAspect,
    speech: ctx.clipSpeech,
    silent: ctx.silentClip,
  });
  return { video: { url: clip.url, content_type: 'video/mp4' }, seed: 42 };
};
