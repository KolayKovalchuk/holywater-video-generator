import { describe, expect, it } from 'vitest';
import { verbatimDiff } from '../src/text/diff.ts';
import { containsLine } from '../src/text/leak.ts';
import { buildCues } from '../src/text/subtitle-timing.ts';
import { validateIdea } from '../src/workflow/steps/ingest.ts';

/** The word-for-word check must not accept a take that says something else (D1, D2). */

const match = (line: string, heard: string) => verbatimDiff(line, heard).match;

describe('apostrophes (D1)', () => {
  it.each([
    ["We're here now", 'Were here now'],
    ["I'll go", 'Ill go'],
    ["She'll wait", 'Shell wait'],
    ["He'll wait", 'Hell wait'],
    ["We'll wait", 'Well wait'],
    ["I'd say so", 'Id say so'],
    ["We'd say so", 'Wed say so'],
    ["She'd say so", 'Shed say so'],
    ["I can't", 'I cant'],
    ['Were here now', "We're here now"],
    ['Well, wait', "We'll wait"],
    ["I got three A's", 'I got three as'],
  ])('%s is not %s', (line, heard) => {
    expect(match(line, heard)).toBe(false);
  });

  it.each([
    ["We're here now.", 'We’re here now'],
    ['We´re here now.', "We're here now"],
    // Same sound, so no STT can tell them apart.
    ["It's gone", 'Its gone'],
    ["My brother's watch", 'My brothers watch'],
    ["My brothers' watch", "My brother's watch"],
    // Spellings without the apostrophe that are no other word.
    ["I don't know", 'I dont know'],
    ['I dont know', "I don't know"],
    ["I'm sure they've gone", 'Im sure theyve gone'],
    // Single quotes and clipped words.
    ["He said 'go' twice", 'He said go twice'],
    ["Get 'em", 'Get em'],
    ["Five o'clock", "5 o'clock"],
  ])('%s is %s', (line, heard) => {
    expect(match(line, heard)).toBe(true);
  });
});

describe('brackets (D2)', () => {
  it.each([
    ['I (never) loved you', 'I loved you'],
    ['Wait ( do not go', 'Wait'],
    ['(I hate you)', ''],
    ['[Run]', '(x)'],
    ['I loved you [once]', 'I loved you'],
    // An unclosed bracket in the transcript must not hide the words after it.
    ['Wait', 'Wait (do not go'],
    ['Wait', 'Wait (do not go]'],
    ['...', ''],
  ])('"%s" is not "%s"', (line, heard) => {
    expect(match(line, heard)).toBe(false);
  });

  it.each([
    ['I (never) loved you', 'I never loved you'],
    ['(I hate you)', 'I hate you'],
    ['I knew it', '(laughs) I knew it [music playing]'],
    ['I knew it', 'I (laughs (softly)) knew it'],
  ])('"%s" is "%s"', (line, heard) => {
    expect(match(line, heard)).toBe(true);
  });

  it('bracketed words of the line get their own subtitle timing', () => {
    const words = ['I', 'never', 'loved', 'you'].map((text, i) => ({ text, start: i, end: i + 0.9 }));
    const cues = buildCues('I (never) loved you', words, { maxWords: 1 });
    expect(cues.map((c) => [c.text, c.startS])).toEqual([
      ['I', 0],
      ['(never)', 1],
      ['loved', 2],
      ['you', 3],
    ]);
  });

  it('an audio event in the transcript does not shift the subtitles', () => {
    const words = ['(laughs)', 'I', 'knew'].map((text, i) => ({ text, start: i, end: i + 0.9 }));
    expect(buildCues('I knew', words, { maxWords: 1 }).map((c) => c.startS)).toEqual([1, 2]);
    // A dropped word must not take the event's time: it fills the gap between its neighbours.
    const dropped = ['I', '(laughs)', 'knew'].map((text, i) => ({ text, start: i, end: i + 0.9 }));
    expect(buildCues('I really knew', dropped, { maxWords: 1 })[1]!.startS).toBe(0.9);
  });

  it('an idea whose line has no words is rejected before anything is paid for', () => {
    expect(validateIdea('He says "..." and leaves.')).toMatch(/no words/);
    expect(validateIdea('He says "Go!" and leaves.')).toBeNull();
  });

  it('the leak check still sees bracketed and apostrophe-free copies of the line', () => {
    expect(containsLine('she says I hate you softly', '(I hate you)')).toBe(true);
    expect(containsLine('a title: were here now', "We're here now")).toBe(true);
  });
});
