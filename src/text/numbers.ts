/**
 * Number words → digits, so "twenty-five", "twenty five" and "25" normalise to the same token.
 * The same rules run on the line and on the transcript, so they only need to be consistent,
 * not linguistically complete.
 */

export const ONES: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
};
export const TEENS: Record<string, number> = {
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};
export const TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};
export const SCALES: Record<string, number> = {
  hundred: 100,
  thousand: 1_000,
  million: 1_000_000,
  billion: 1_000_000_000,
};
const ORDINAL_ONES: Record<string, number> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9,
  tenth: 10,
  eleventh: 11,
  twelfth: 12,
  thirteenth: 13,
  fourteenth: 14,
  fifteenth: 15,
  sixteenth: 16,
  seventeenth: 17,
  eighteenth: 18,
  nineteenth: 19,
};
const ORDINAL_TENS: Record<string, number> = {
  twentieth: 20,
  thirtieth: 30,
  fortieth: 40,
  fiftieth: 50,
  sixtieth: 60,
  seventieth: 70,
  eightieth: 80,
  ninetieth: 90,
};
const ORDINAL_SCALES: Record<string, number> = { hundredth: 100, thousandth: 1_000, millionth: 1_000_000 };

type Kind = 'ones' | 'teen' | 'tens' | 'scale' | 'ordOnes' | 'ordTens' | 'ordScale';

export function numberWordKind(word: string): Kind | undefined {
  if (word in ONES) return 'ones';
  if (word in TEENS) return 'teen';
  if (word in TENS) return 'tens';
  if (word in SCALES) return 'scale';
  if (word in ORDINAL_ONES) return 'ordOnes';
  if (word in ORDINAL_TENS) return 'ordTens';
  if (word in ORDINAL_SCALES) return 'ordScale';
  return undefined;
}

function wordValue(word: string): number {
  return (
    ONES[word] ??
    TEENS[word] ??
    TENS[word] ??
    SCALES[word] ??
    ORDINAL_ONES[word] ??
    ORDINAL_TENS[word] ??
    ORDINAL_SCALES[word] ??
    Number.NaN
  );
}

export const ORDINAL_SUFFIX = 'ord';

/**
 * Splits a run of number words into cardinal groups by English number grammar, e.g.
 * "nineteen ninety nine" → [19][99], "one hundred twenty three" → [123].
 * A trailing ordinal word marks its group as ordinal.
 */
export function parseNumberRun(words: string[]): { value: number; ordinal: boolean; count: number }[] {
  const groups: { value: number; ordinal: boolean; count: number }[] = [];
  let total = 0;
  let current = 0;
  let last: Kind | 'and' | undefined;
  let count = 0;
  let ordinal = false;

  const flush = () => {
    if (count > 0) groups.push({ value: total + current, ordinal, count });
    total = 0;
    current = 0;
    last = undefined;
    count = 0;
    ordinal = false;
  };

  for (const word of words) {
    if (word === 'and') {
      // "two hundred and five": only valid after a scale word.
      if (last === 'scale') {
        last = 'and';
        count++;
        continue;
      }
      throw new Error('parseNumberRun: "and" is only allowed right after a scale word');
    }
    const kind = numberWordKind(word);
    if (!kind) throw new Error(`parseNumberRun: "${word}" is not a number word`);
    if (ordinal) flush();
    const v = wordValue(word);
    const isOrd = kind.startsWith('ord');
    const base: Kind = kind === 'ordOnes' ? (v < 10 ? 'ones' : 'teen') : kind === 'ordTens' ? 'tens' : kind;
    const effective = isOrd && base === 'ordScale' ? 'scale' : base;

    // Can this word continue the current group?
    let continues: boolean;
    if (last === undefined) continues = true;
    else if (effective === 'scale') continues = last !== 'scale' || v > (current || 1);
    else if (last === 'tens') continues = effective === 'ones' && v > 0;
    else if (last === 'scale' || last === 'and') continues = true;
    else continues = false; // after ones or teen only a scale may follow
    if (!continues) flush();

    if (effective === 'scale') {
      if (v >= 1_000) {
        total += (current || 1) * v;
        current = 0;
      } else {
        current = (current || 1) * v;
      }
    } else {
      current += v;
    }
    last = effective;
    count++;
    if (isOrd) ordinal = true;
  }
  flush();

  // Year style: exactly two adjacent two-digit groups, e.g. "nineteen ninety nine" → 1999.
  const merged: typeof groups = [];
  for (let i = 0; i < groups.length; i++) {
    const a = groups[i]!;
    const b = groups[i + 1];
    if (b && !a.ordinal && a.value >= 10 && a.value <= 99 && b.value >= 10 && b.value <= 99) {
      merged.push({ value: a.value * 100 + b.value, ordinal: b.ordinal, count: a.count + b.count });
      i++;
    } else merged.push(a);
  }
  return merged;
}
