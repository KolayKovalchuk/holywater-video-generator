import { mockWordTimings, readMockSpeech } from '../fal/mock-media.ts';
import type { MockResponder } from '../fal/transport.ts';

/** Answers like fal's Whisper: `{ text, chunks: [{ timestamp: [start, end], text }] }`. */
export const whisperLargeV3Mock: MockResponder = async (input) => {
  const speech = await readMockSpeech(String(input.audio_url));
  const timed = mockWordTimings(speech.text, speech.durationS);
  return {
    text: ` ${timed.map((w) => w.text).join(' ')}`,
    chunks: timed.map((w) => ({ timestamp: [w.start, w.end], text: ` ${w.text}` })),
    inferred_languages: ['en'],
    diarization_segments: [],
  };
};
