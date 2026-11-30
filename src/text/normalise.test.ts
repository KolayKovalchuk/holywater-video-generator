import { describe, expect, it } from 'vitest';
import { verbatimDiff } from './diff.ts';
import { normaliseText } from './normalise.ts';
import { parseNumberRun } from './numbers.ts';

const same = (a: string, b: string) => expect(normaliseText(a)).toEqual(normaliseText(b));
const differ = (a: string, b: string) => expect(normaliseText(a)).not.toEqual(normaliseText(b));

describe('normaliser: digits against words', () => {
  it('matches "25" with "twenty-five" and "twenty five"', () => {
    same('I am 25.', 'I am twenty-five');
    same('I am 25.', 'I am twenty five.');
    expect(normaliseText('twenty-five')).toEqual(['25']);
  });

  it('matches larger cardinals, with and without "and"', () => {
    same('123', 'one hundred twenty three');
    same('205', 'two hundred and five');
    same('1,500 people', 'fifteen hundred people');
    same('1500', 'one thousand five hundred');
    same('2,000,000', 'two million');
  });

  it('matches years said in pairs', () => {
    same('in 1999', 'in nineteen ninety-nine');
    same('2024', 'twenty twenty-four');
    same('2024', 'two thousand twenty four');
  });

  it('matches ordinals', () => {
    same('the 1st time', 'the first time');
    same('on the 21st', 'on the twenty-first');
    same('3rd floor', 'third floor');
  });

  it('matches decimals, currency, percent and times', () => {
    same('3.5 miles', 'three point five miles');
    same('$5', 'five dollars');
    same('£20', 'twenty pounds');
    same('50%', 'fifty percent');
    same('at 3:30', 'at three thirty');
  });

  it('keeps different numbers different', () => {
    differ('25', 'twenty-six');
    differ('1999', '1998');
    differ('the 1st', 'the 2nd');
  });

  it('does not merge unrelated numbers into one', () => {
    expect(normaliseText('one two three')).toEqual(['1', '2', '3']);
    expect(normaliseText('five 5')).toEqual(['5', '5']);
  });
});

describe('normaliser: casing and punctuation', () => {
  it('ignores case', () => same('Hello World', 'hello world'));
  it('ignores punctuation and curly quotes', () => {
    same('Wait—what?! "No," she said…', 'wait what no she said');
    same('It’s mine.', "It's mine");
    same("don't", 'dont');
  });
  it('splits hyphenated words', () => same('well-known', 'well known'));
  it('drops bracketed audio events from a transcript, and keeps bracketed words of a line', () => {
    const transcript = (text: string) => normaliseText(text, { dropBracketed: true });
    expect(transcript('(laughs) I knew it [music]')).toEqual(['i', 'knew', 'it']);
    expect(transcript('[ music ]')).toEqual([]);
    expect(normaliseText('I (never) knew')).toEqual(['i', 'never', 'knew']);
  });
});

describe('normaliser: names and abbreviations', () => {
  it('ignores accents in names', () => same('Zoë and José', 'Zoe and Jose'));
  it('keeps different names different', () => differ('Kasia', 'Kasha'));
  it('matches written abbreviations with spoken forms', () => {
    same('Mr. Smith', 'Mister Smith');
    same('Dr. Ortiz', 'Doctor Ortiz');
    same('OK', 'okay');
  });
});

describe('verbatim check', () => {
  it('passes on an exact take', () => {
    expect(
      verbatimDiff('We leave at 5, not a minute later.', 'We leave at five not a minute later').match,
    ).toBe(true);
  });
  it('fails on a dropped word', () => {
    const d = verbatimDiff('I will never forgive you', 'I will forgive you');
    expect(d.match).toBe(false);
    expect(d.ops.filter((o) => o.op === 'del').map((o) => (o.op === 'del' ? o.expected : ''))).toEqual([
      'never',
    ]);
  });
  it('fails on a swapped word', () => {
    const d = verbatimDiff('Give me the red key', 'Give me the blue key');
    expect(d.match).toBe(false);
    expect(d.edits).toBe(1);
  });
  it('fails on an added word', () => {
    expect(verbatimDiff('Run now', 'Run right now').match).toBe(false);
  });
});

describe('parseNumberRun', () => {
  it('splits by grammar', () => {
    expect(parseNumberRun(['one', 'two']).map((g) => g.value)).toEqual([1, 2]);
    expect(parseNumberRun(['twenty', 'five']).map((g) => g.value)).toEqual([25]);
    expect(parseNumberRun(['hundred']).map((g) => g.value)).toEqual([100]);
  });
});
