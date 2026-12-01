import { describe, expect, it } from 'vitest';
import { countSentences, LINE_PLACEHOLDER, parseLine } from './line.ts';

describe('parseLine (ADR 0001)', () => {
  it('takes the quoted text exactly', () => {
    const p = parseLine('A tired detective looks at the rain and says "We were never partners, Jack."');
    expect(p.line).toBe('We were never partners, Jack.');
    expect(p.maskedIdea).toBe(`A tired detective looks at the rain and says ${LINE_PLACEHOLDER}`);
    expect(p.quoted).toBe(true);
  });

  it('accepts curly quotes', () => {
    expect(parseLine('She whispers “I kept the letter.”').line).toBe('I kept the letter.');
  });

  it('speaks the whole input when there are no quotes', () => {
    const idea = 'The old lighthouse keeper tells the storm she is not afraid.';
    const p = parseLine(idea);
    expect(p.line).toBe(idea);
    expect(p.maskedIdea).toBe(LINE_PLACEHOLDER);
    expect(p.quoted).toBe(false);
  });

  it('joins several quoted parts in order', () => {
    const p = parseLine('"Hello," she says, then after a pause: "how have you been?"');
    expect(p.line).toBe('Hello, how have you been?');
    expect(p.maskedIdea).toBe(`${LINE_PLACEHOLDER} she says, then after a pause: ${LINE_PLACEHOLDER}`);
  });

  it('keeps numbers and punctuation inside the quotes untouched', () => {
    expect(parseLine('He shouts "Room 237 — now!!"').line).toBe('Room 237 — now!!');
  });

  it('never leaves the line text in the masked idea', () => {
    const p = parseLine('A girl on a rooftop says "I can see the whole city from here."');
    expect(p.maskedIdea).not.toContain('whole city');
  });
});

describe('countSentences', () => {
  it('counts sentences outside quotes', () => {
    expect(countSentences('A man waits. He says "Stop. Now. Please."')).toBe(2);
    expect(countSentences('One sentence without an end mark')).toBe(1);
    expect(countSentences('One. Two. Three. Four.')).toBe(4);
  });
  it('does not count abbreviations', () => {
    expect(countSentences('Mr. Smith opens the door.')).toBe(1);
  });
});
