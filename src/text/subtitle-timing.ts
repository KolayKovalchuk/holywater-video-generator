import type { SubtitleCue } from '../media/index.ts';
import type { SttWord } from '../providers/types.ts';
import { alignTokens } from './diff.ts';
import { canonicalTokens } from './normalise.ts';

/**
 * Subtitle cues for the burn-in (ADR 0013): the text is the input line, never the transcript;
 * the timing comes from the verified take's STT word timings. Line words are matched to transcript
 * words with the same alignment verify_audio uses; a line word with no match (possible on a
 * human-verified take) takes its timing from its neighbours.
 */

export type CueOptions = {
  leadInS: number;
  maxChars: number;
  maxWords: number;
  minCueS: number;
  /** Silence inserted into the take: every word after `afterWord` is that much later. */
  pauses: { afterWord: number; durationS: number }[];
};

export const DEFAULT_CUE_OPTIONS: CueOptions = {
  leadInS: 0,
  maxChars: 26,
  maxWords: 5,
  minCueS: 0.6,
  pauses: [],
};

type Timed = {
  word: string;
  start: number | null;
  end: number | null;
  /** False when the word has no match in the transcript, so its timing comes from its neighbours. */
  matched: boolean;
};

export function timeLineWords(line: string, words: SttWord[]): Timed[] {
  const display = line.split(/\s+/).filter((w) => w.length > 0);
  const lineTokens = canonicalTokens(display);
  const sttTokens = canonicalTokens(
    words.map((w) => w.text),
    { dropBracketed: true },
  );
  const spanOf = (sources: number[]) => {
    const ws = sources.map((s) => words[s]).filter((w): w is SttWord => w !== undefined);
    return ws.length === 0
      ? null
      : { start: Math.min(...ws.map((w) => w.start)), end: Math.max(...ws.map((w) => w.end)) };
  };

  const timed: Timed[] = display.map((word) => ({ word, start: null, end: null, matched: false }));
  for (const op of alignTokens(
    lineTokens.map((t) => t.text),
    sttTokens.map((t) => t.text),
  )) {
    if (op.op !== 'equal' && op.op !== 'sub') continue;
    const span = spanOf(sttTokens[op.a]!.sources);
    if (!span) continue;
    for (const d of lineTokens[op.e]!.sources) {
      const t = timed[d]!;
      t.matched = true;
      t.start = t.start === null ? span.start : Math.min(t.start, span.start);
      t.end = t.end === null ? span.end : Math.max(t.end, span.end);
    }
  }
  fillGaps(timed, words);
  return timed;
}

/** Words without timing share the gap between their timed neighbours evenly. */
function fillGaps(timed: Timed[], words: SttWord[]): void {
  const firstStart = words[0]?.start ?? 0;
  const lastEnd = words.at(-1)?.end ?? firstStart + timed.length * 0.4;
  let i = 0;
  while (i < timed.length) {
    if (timed[i]!.start !== null) {
      i++;
      continue;
    }
    let j = i;
    while (j < timed.length && timed[j]!.start === null) j++;
    const from = i > 0 ? timed[i - 1]!.end! : firstStart;
    const to = j < timed.length ? timed[j]!.start! : Math.max(lastEnd, from);
    const step = (to - from) / (j - i);
    for (let k = i; k < j; k++) {
      timed[k]!.start = from + step * (k - i);
      timed[k]!.end = from + step * (k - i + 1);
    }
    i = j;
  }
}

export function buildCues(line: string, words: SttWord[], options: Partial<CueOptions> = {}): SubtitleCue[] {
  const opts = { ...DEFAULT_CUE_OPTIONS, ...options };
  const timed = timeLineWords(line, words).map((t, i) => {
    const shift = opts.pauses.reduce((s, p) => (i > p.afterWord ? s + p.durationS : s), 0);
    return { ...t, start: t.start! + shift, end: t.end! + shift };
  });
  const groups: Timed[][] = [];
  let current: Timed[] = [];
  let chars = 0;
  for (const t of timed) {
    const extra = (current.length ? 1 : 0) + t.word.length;
    if (current.length > 0 && (chars + extra > opts.maxChars || current.length >= opts.maxWords)) {
      groups.push(current);
      current = [];
      chars = 0;
    }
    current.push(t);
    chars += (current.length > 1 ? 1 : 0) + t.word.length;
    const endsClause = /[.!?…]["”']?$/.test(t.word) || (/[,;:]$/.test(t.word) && current.length >= 2);
    if (endsClause) {
      groups.push(current);
      current = [];
      chars = 0;
    }
  }
  if (current.length) groups.push(current);

  const cues: SubtitleCue[] = groups.map((g) => ({
    startS: g[0]!.start! + opts.leadInS,
    endS: g.at(-1)!.end! + opts.leadInS,
    text: g.map((t) => t.word).join(' '),
  }));
  for (let k = 0; k < cues.length; k++) {
    const cue = cues[k]!;
    const next = cues[k + 1];
    if (cue.endS - cue.startS < opts.minCueS) cue.endS = cue.startS + opts.minCueS;
    // Keep each cue on screen until the next one starts, if the gap is short.
    if (next && next.startS - cue.endS < 0.4) cue.endS = next.startS;
    if (next && cue.endS > next.startS) cue.endS = next.startS;
  }
  return cues;
}
