import path from 'node:path';
import { GenerationFailedError } from '../../core/errors.ts';
import { mockWordTimings, readMockSpeech } from '../fal/mock-media.ts';
import type { MockResponder } from '../fal/transport.ts';

/** The formats the real Scribe lists when it refuses a file with HTTP 422. */
const SUPPORTED = ['.mp3', '.wav', '.m4a', '.ogg', '.flac', '.aac'];

/**
 * Answers like fal's Scribe v2: words with `type` word/spacing/audio_event and timings.
 * It "hears" the mock take through its sidecar, and adds an audio event the mapper must drop.
 */
export const elevenlabsScribeV2Mock: MockResponder = async (input) => {
  const ext = path.extname(new URL(String(input.audio_url)).pathname);
  if (!SUPPORTED.includes(ext)) {
    throw new GenerationFailedError(`HTTP 422: Unsupported audio format ${ext} (unsupported_audio_format)`);
  }
  const speech = await readMockSpeech(String(input.audio_url));
  const timed = mockWordTimings(speech.text, speech.durationS);
  const words: { text: string; type: string; start: number; end: number }[] = [];
  timed.forEach((w, i) => {
    if (i > 0) words.push({ text: ' ', type: 'spacing', start: timed[i - 1]!.end, end: w.start });
    words.push({ ...w, type: 'word' });
  });
  words.push({ text: '(breath)', type: 'audio_event', start: speech.durationS - 0.1, end: speech.durationS });
  return {
    text: timed.map((w) => w.text).join(' '),
    language_code: String(input.language_code ?? 'en'),
    language_probability: 0.99,
    words,
  };
};
