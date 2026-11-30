import { applySpeechFault, writeMockTake } from '../fal/mock-media.ts';
import type { MockResponder } from '../fal/transport.ts';

/** Answers like fal's Eleven Multilingual v2: `{ audio: { url } }`, no duration. */
export const elevenMultilingualV2Mock: MockResponder = async (input, ctx) => {
  const text = String(input.text ?? '');
  const take = await writeMockTake(ctx.filesDir, ctx.requestId, applySpeechFault(text, ctx.speechFault));
  return { audio: { url: take.url, content_type: 'audio/mpeg' }, timestamps: null };
};
