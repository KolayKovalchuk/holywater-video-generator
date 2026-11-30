import { numberWordKind, ORDINAL_SUFFIX, parseNumberRun } from './numbers.ts';

/**
 * The normaliser for the verbatim check (ADR 0010). The same function runs on the line and on the
 * transcript, then the token lists must match exactly. It handles:
 * - casing, accents, curly quotes, apostrophes and punctuation;
 * - digits against words ("25" = "twenty-five" = "twenty five", "1st" = "first", "1,500" = "fifteen hundred");
 * - currency and percent signs ("$5" = "five dollars", "5%" = "5 percent");
 * - a few written abbreviations ("Mr." = "mister");
 * - non-word tokens: bracketed audio events like "(laughs)" or "[music]" are dropped.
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

type Raw = { text: string; src: number };

function stripAccents(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}+/gu, '');
}

/** Splits one input piece into lower-case raw tokens. Bracket depth carries across pieces. */
function rawTokens(piece: string, src: number, depth: { value: number }): Raw[] {
  let text = stripAccents(piece.normalize('NFKC')).toLowerCase();
  // Remove bracketed spans (audio events), tracking depth across pieces.
  let kept = '';
  for (const ch of text) {
    if (ch === '(' || ch === '[') depth.value++;
    else if (ch === ')' || ch === ']') depth.value = Math.max(0, depth.value - 1);
    else if (depth.value === 0) kept += ch;
  }
  text = kept;
  text = text
    .replace(/[‘’ʼ`´]/g, "'")
    .replace(/&/g, ' and ')
    .replace(/(\d),(?=\d{3}\b)/g, '$1') // 1,500 → 1500
    .replace(/(\d):(?=\d)/g, '$1 ') // 3:30 → 3 30
    .replace(/([$£€])\s*(\d+(?:\.\d+)?)/g, (_, c: string, n: string) => `${n} ${CURRENCY[c]}`)
    .replace(/(\d+(?:\.\d+)?)\s*%/g, '$1 percent')
    .replace(/(\d+)(st|nd|rd|th)\b/g, `$1${ORDINAL_SUFFIX}`)
    .replace(/[-‐-―—–_/]+/g, ' ') // hyphens and dashes split words
    .replace(/'/g, '') // don't → dont
    .replace(/(\d)\.(?=\d)/g, '$1DECIMALPOINT') // keep decimal points
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/DECIMALPOINT/g, '.');
  return text
    .split(/\s+/)
    .filter((t) => t.length > 0)
    .map((t) => ({ text: ABBREVIATIONS[t] ?? t, src }));
}

function isNumberWord(t: string): boolean {
  return numberWordKind(t) !== undefined;
}

export function canonicalTokens(pieces: string[]): CanonToken[] {
  const depth = { value: 0 };
  const raw = pieces.flatMap((p, i) => rawTokens(p, i, depth));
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

/** Normalised tokens of a text, for the verbatim check. */
export function normaliseText(text: string): string[] {
  return canonicalTokens(text.split(/\s+/).filter((p) => p.length > 0)).map((t) => t.text);
}
