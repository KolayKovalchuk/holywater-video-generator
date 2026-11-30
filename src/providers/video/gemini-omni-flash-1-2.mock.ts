import { writeMockClip } from '../fal/mock-media.ts';
import type { MockResponder } from '../fal/transport.ts';

/** Answers like fal's Gemini Omni Flash 1.2: `{ video: { url } }`, a 9:16 clip with its own audio track. */
export const geminiOmniFlash12Mock: MockResponder = async (input, ctx) => {
  const clip = await writeMockClip(ctx.filesDir, ctx.requestId, {
    durationS: Number(input.duration ?? 8),
    resolution: String(input.resolution ?? '360p'),
    wrongAspect: ctx.wrongAspect,
    speech: ctx.clipSpeech,
    silent: ctx.silentClip,
  });
  return { video: { url: clip.url, content_type: 'video/mp4', file_name: `${ctx.requestId}.mp4` } };
};
