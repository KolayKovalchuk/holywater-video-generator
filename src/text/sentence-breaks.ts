import type { SttWord } from '../providers/types.ts';
import { timeLineWords } from './subtitle-timing.ts';

/** A stretch of silence measured in the take, in seconds. */
export type Silence = { startS: number; endS: number };

/** A place between two sentences of the take where silence can be inserted. */
export type SentenceBreak = {
  /** Index of the last line word before it. */
  afterWord: number;
  /** Seconds into the take. */
  atS: number;
};

const ENDS_SENTENCE = /[.!?…]["'“”’)\]]*$/;
const ABBREVIATION = /^["'“‘([]*(Mr|Mrs|Ms|Dr|St|Jr|Sr|Prof|vs|etc|e\.g|i\.e)\.["'“”’)\]]*$/i;
/** How far the STT timings may be from the measured silence. */
const SLACK_S = 0.15;

/**
 * Where a pause can go between the line's sentences. The STT timings only say where to look: the
 * cut is in the middle of a silence measured in the audio, so it never lands inside a word. A
 * sentence end gets no break if there is no such silence, or if a word next to it has no match in
 * the transcript (possible on a human-verified take).
 */
export function findSentenceBreaks(line: string, words: SttWord[], silences: Silence[]): SentenceBreak[] {
  const timed = timeLineWords(line, words);
  const breaks: SentenceBreak[] = [];
  for (let i = 0; i + 1 < timed.length; i++) {
    const before = timed[i]!;
    const after = timed[i + 1]!;
    if (!ENDS_SENTENCE.test(before.word) || ABBREVIATION.test(before.word)) continue;
    if (!before.matched || !after.matched) continue;
    const gap = silences
      .filter((s) => s.startS > 0 && s.startS < after.start! + SLACK_S && s.endS > before.end! - SLACK_S)
      .sort((a, b) => b.endS - b.startS - (a.endS - a.startS))[0];
    if (!gap) continue;
    const atS = Math.round(((gap.startS + gap.endS) / 2) * 1000) / 1000;
    // Two one-word sentences can be close enough to find the same silence: it is used once.
    if (atS <= (breaks.at(-1)?.atS ?? 0)) continue;
    breaks.push({ afterWord: i, atS });
  }
  return breaks;
}
