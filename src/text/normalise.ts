import { numberWordKind, ORDINAL_SUFFIX, parseNumberRun } from './numbers.ts';

/**
 * The normaliser for the verbatim check (ADR 0010). The same function runs on the line and on the
 * transcript, then the token lists must match exactly. It handles:
 * - casing, accents, curly quotes and punctuation;
 * - apostrophes: "we're" and "were" differ, "its" and "it's" (the same sound) do not;
 * - digits against words ("25" = "twenty-five" = "twenty five", "1st" = "first", "1,500" = "fifteen hundred");
 * - currency and percent signs ("$5" = "five dollars", "5%" = "5 percent");
 * - a few written abbreviations ("Mr." = "mister");
 * - audio events: bracketed text like "(laughs)" or "[music]" is dropped from a transcript only.
 *   Brackets in the line hold words to speak, so they are kept and checked.
 *
 * Each output token remembers which input pieces it came from, so subtitle timing can map line
 * words to transcript words.
 */

export type CanonToken = { text: string; sources: number[] };

const ABBREVIATIONS: Record<string, string> = {
  mister: 'mr',
  missus: 'mrs',
  doctor: 'dr',
  okay: 'ok',
  versus: 'vs',
};

const CURRENCY: Record<string, string> = { $: 'dollars', '£': 'pounds', '€': 'euros' };

/** Contractions written without their apostrophe, where that spelling is no other word. */
const CONTRACTIONS: Record<string, string> = Object.fromEntries(
  (
    "don't didn't doesn't isn't aren't wasn't weren't haven't hasn't hadn't couldn't wouldn't " +
    "shouldn't mustn't needn't you're they're i'm i've you've we've they've you'll they'll it'll you'd they'd"
  )
    .split(' ')
    .map((word) => [word.replace("'", ''), word]),
);

export type NormaliseOptions = {
  /** Drop balanced bracketed spans: set for STT transcripts, where they are audio events. */
  dropBracketed?: boolean;
  /** Ignore apostrophes altogether. For finding copies of the line, never for the verbatim check. */
  ignoreApostrophes?: boolean;
};

type Raw = { text: string; src: number };

/** Apostrophe variants. Mapped before NFKC, which turns some of them into a space and an accent. */
function plainApostrophes(text: string): string {
  return text.replace(/[‘’ʼ`´′＇]/g, "'");
}

/**
 * Blanks out balanced bracketed spans, also when one covers several pieces. An unclosed bracket
 * drops nothing: it must not hide the words that follow it.
 */
function dropBracketed(pieces: string[]): string[] {
  const chars = pieces.map((p) => [...p.normalize('NFKC')]);
  const flat = chars.flatMap((cs, piece) => cs.map((ch, at) => ({ ch, piece, at })));
  const stack: { index: number; close: string }[] = [];
  flat.forEach(({ ch }, i) => {
    if (ch === '(' || ch === '[') stack.push({ index: i, close: ch === '(' ? ')' : ']' });
    else if (ch === stack.at(-1)?.close) {
      const { index } = stack.pop()!;
      for (const c of flat.slice(index, i + 1)) chars[c.piece]![c.at] = ' ';
    }
  });
  return chars.map((cs) => cs.join(''));
}

/** A word's apostrophes, once the rest of the token is normalised. */
function foldApostrophes(token: string): string {
  const word = token.replace(/^'+|'+$/g, '');
  // "it's" and "its", "brother's" and "brothers" sound the same. Not for one letter: "a's" is not "as".
  const possessive = word.replace(/^(.{2,})'s$/, '$1s');
  return CONTRACTIONS[possessive] ?? possessive;
}

function stripAccents(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}+/gu, '');
}

/** Splits one input piece into lower-case raw tokens. */
function rawTokens(piece: string, src: number, opts: NormaliseOptions): Raw[] {
  let text = stripAccents(piece.normalize('NFKC')).toLowerCase();
  text = text
    .replace(/&/g, ' and ')
    .replace(/(\d),(?=\d{3}\b)/g, '$1') // 1,500 → 1500
    .replace(/(\d):(?=\d)/g, '$1 ') // 3:30 → 3 30
    .replace(/([$£€])\s*(\d+(?:\.\d+)?)/g, (_, c: string, n: string) => `${n} ${CURRENCY[c]}`)
    .replace(/(\d+(?:\.\d+)?)\s*%/g, '$1 percent')
    .replace(/(\d+)(st|nd|rd|th)\b/g, `$1${ORDINAL_SUFFIX}`)
    .replace(/[-‐-―—–_/]+/g, ' ') // hyphens and dashes split words
    .replace(/(\d)'(?=\d)/g, '$1 ') // 5'10 → 5 10
    .replace(/'/g, opts.ignoreApostrophes ? '' : "'")
    .replace(/(\d)\.(?=\d)/g, '$1DECIMALPOINT') // keep decimal points
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .replace(/DECIMALPOINT/g, '.');
  return text
    .split(/\s+/)
    .map((t) => (opts.ignoreApostrophes ? t : foldApostrophes(t)))
    .filter((t) => t.length > 0)
    .map((t) => ({ text: ABBREVIATIONS[t] ?? t, src }));
}

function isNumberWord(t: string): boolean {
  return numberWordKind(t) !== undefined;
}

export function canonicalTokens(pieces: string[], opts: NormaliseOptions = {}): CanonToken[] {
  const plain = pieces.map(plainApostrophes);
  const kept = opts.dropBracketed ? dropBracketed(plain) : plain;
  const raw = kept.flatMap((p, i) => rawTokens(p, i, opts));
  const out: CanonToken[] = [];
  let i = 0;
  while (i < raw.length) {
    const tok = raw[i]!;
    if (!isNumberWord(tok.text)) {
      out.push({ text: tok.text, sources: [tok.src] });
      i++;
      continue;
    }
    // Collect a run of number words; "and" joins only after a scale word and before a number word.
    const run: Raw[] = [];
    while (i < raw.length) {
      const t = raw[i]!;
      if (isNumberWord(t.text)) {
        run.push(t);
        i++;
        continue;
      }
      const prev = run.at(-1)?.text;
      const next = raw[i + 1]?.text;
      if (
        t.text === 'and' &&
        prev &&
        numberWordKind(prev) === 'scale' &&
        next &&
        isNumberWord(next) &&
        numberWordKind(next) !== 'scale'
      ) {
        run.push(t);
        i++;
        continue;
      }
      break;
    }
    let groups = parseNumberRun(run.map((r) => r.text));
    let offset = 0;
    // "point five" after a number: decimal digits.
    if (raw[i]?.text === 'point' && raw[i + 1] && numberWordKind(raw[i + 1]!.text) === 'ones') {
      const digits: Raw[] = [];
      let j = i + 1;
      while (raw[j] && numberWordKind(raw[j]!.text) === 'ones') digits.push(raw[j++]!);
      const last = groups.at(-1);
      if (last && !last.ordinal) {
        const decimals = digits.map((d) => String(parseNumberRun([d.text])[0]?.value ?? '')).join('');
        groups = [...groups.slice(0, -1), { ...last, value: Number(`${last.value}.${decimals}`) }];
        run.push(raw[i]!, ...digits);
        groups[groups.length - 1]!.count += 1 + digits.length;
        i = j;
      }
    }
    for (const g of groups) {
      const used = run.slice(offset, offset + g.count);
      offset += g.count;
      out.push({
        text: g.ordinal ? `${g.value}${ORDINAL_SUFFIX}` : String(g.value),
        sources: [...new Set(used.map((u) => u.src))],
      });
    }
  }
  return out;
}

/** Normalised tokens of a text. The defaults are for the line; a transcript sets `dropBracketed`. */
export function normaliseText(text: string, opts: NormaliseOptions = {}): string[] {
  return canonicalTokens(
    text.split(/\s+/).filter((p) => p.length > 0),
    opts,
  ).map((t) => t.text);
}
