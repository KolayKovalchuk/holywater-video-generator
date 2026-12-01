import { canonicalTokens } from './normalise.ts';

/**
 * Finding copies of the spoken line in other text. Looser than the verbatim check on purpose: a copy
 * without its apostrophes is still a copy.
 */

/** `tokens`' word runs that equal `needle`'s words, as [first, end) pairs. */
function runsOf(needle: string[], tokens: string[]): [number, number][] {
  const runs: [number, number][] = [];
  if (needle.length === 0) return runs;
  for (let i = 0; i + needle.length <= tokens.length; i++) {
    if (needle.every((word, j) => tokens[i + j] === word)) {
      runs.push([i, i + needle.length]);
      i += needle.length - 1;
    }
  }
  return runs;
}

const pieces = (text: string) => text.split(/\s+/).filter((p) => p.length > 0);
const loose = (text: string) => canonicalTokens(pieces(text), { ignoreApostrophes: true });

/** True when `text` contains the line's words as one contiguous run, after normalisation. */
export function containsLine(text: string, line: string): boolean {
  const needle = loose(line).map((t) => t.text);
  return (
    runsOf(
      needle,
      loose(text).map((t) => t.text),
    ).length > 0
  );
}

/** Replaces every copy of `part` in `text` with `placeholder`, whatever its case and punctuation. */
export function maskCopies(text: string, part: string, placeholder: string): string {
  const words = pieces(text);
  const tokens = canonicalTokens(words, { ignoreApostrophes: true });
  const needle = loose(part).map((t) => t.text);
  const runs = runsOf(
    needle,
    tokens.map((t) => t.text),
  );
  if (runs.length === 0) return text;
  const out: (string | null)[] = [...words];
  for (const [first, end] of runs) {
    const covered = tokens.slice(first, end).flatMap((t) => t.sources);
    const from = Math.min(...covered);
    const to = Math.max(...covered);
    const trailing = /[.,!?…;:]+$/.exec(words[to]!)?.[0] ?? '';
    for (let i = from; i <= to; i++) out[i] = null;
    out[from] = placeholder + trailing;
  }
  const lead = /^\s/.test(text) ? ' ' : '';
  const tail = /\s$/.test(text) ? ' ' : '';
  return lead + out.filter((w) => w !== null).join(' ') + tail;
}

/**
 * True when text written by the LLM contains the line. Checked: the whole line, and every quoted
 * part of two or more words. A one-word part would reject ordinary prompts, and the mask already
 * keeps it from the LLM.
 */
export function leaksLine(text: string, line: string, parts: string[]): boolean {
  return (
    containsLine(text, line) || parts.some((part) => loose(part).length >= 2 && containsLine(text, part))
  );
}
