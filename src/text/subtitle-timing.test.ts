import { describe, expect, it } from 'vitest';
import { buildCues, timeLineWords } from './subtitle-timing.ts';

const words = (spec: [string, number, number][]) => spec.map(([text, start, end]) => ({ text, start, end }));

describe('subtitle timing (ADR 0013)', () => {
  it('uses the line text and the STT timings', () => {
    const stt = words([
      ['I', 0.1, 0.2],
      ['am', 0.25, 0.4],
      ['25', 0.45, 1.0],
      ['years', 1.05, 1.4],
      ['old', 1.45, 1.7],
    ]);
    const timed = timeLineWords('I am twenty-five years old.', stt);
    expect(timed.map((t) => t.word)).toEqual(['I', 'am', 'twenty-five', 'years', 'old.']);
    expect(timed[2]).toMatchObject({ start: 0.45, end: 1.0 });
  });

  it('maps a two-word number in the line to one transcript word', () => {
    const timed = timeLineWords(
      'Room twenty five',
      words([
        ['Room', 0, 0.3],
        ['25', 0.4, 1.0],
      ]),
    );
    expect(timed[1]).toMatchObject({ start: 0.4, end: 1.0 });
    expect(timed[2]).toMatchObject({ start: 0.4, end: 1.0 });
  });

  it('fills a word the transcript misheard from its neighbours (human-verified take)', () => {
    const timed = timeLineWords(
      'Meet Kasia at noon',
      words([
        ['Meet', 0, 0.3],
        ['Kasha', 0.4, 0.8],
        ['at', 0.9, 1.0],
        ['noon', 1.1, 1.5],
      ]),
    );
    // "Kasia" vs "Kasha" is a substitution: it still takes the transcript word's timing.
    expect(timed[1]).toMatchObject({ start: 0.4, end: 0.8 });
  });

  it('interpolates a word the transcript dropped', () => {
    const timed = timeLineWords(
      'one two three',
      words([
        ['one', 0, 0.5],
        ['three', 1.5, 2.0],
      ]),
    );
    expect(timed[1]!.start).toBeCloseTo(0.5);
    expect(timed[1]!.end).toBeCloseTo(1.5);
  });

  it('groups words into short cues, shifted by the lead-in, keeping the line text', () => {
    const line = 'We were never partners, Jack. You just never noticed.';
    const stt = words(
      line
        .split(' ')
        .map((w, i) => [w.replace(/[.,]/g, ''), i * 0.5, i * 0.5 + 0.4] as [string, number, number]),
    );
    const cues = buildCues(line, stt, { leadInS: 0.5 });
    expect(cues.map((c) => c.text).join(' ')).toBe(line);
    expect(cues[0]!.startS).toBeCloseTo(0.5);
    for (const c of cues) expect(c.text.length).toBeLessThanOrEqual(26);
    for (let i = 1; i < cues.length; i++) expect(cues[i]!.startS).toBeGreaterThanOrEqual(cues[i - 1]!.endS);
  });
});
