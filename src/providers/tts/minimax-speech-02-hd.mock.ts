import { applySpeechFault, writeMockTake } from '../fal/mock-media.ts';
import type { MockResponder } from '../fal/transport.ts';

/** Answers like fal's MiniMax Speech-02 HD: `{ audio: { url }, duration_ms }`. */
export const minimaxSpeech02HdMock: MockResponder = async (input, ctx) => {
  const text = String(input.text ?? '');
  const take = await writeMockTake(ctx.filesDir, ctx.requestId, applySpeechFault(text, ctx.speechFault));
  return {
    audio: { url: take.url, content_type: 'audio/mpeg', file_name: `${ctx.requestId}.mp3` },
    duration_ms: Math.round(take.durationS * 1000),
  };
};
