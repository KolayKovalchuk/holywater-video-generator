import { containsLine, maskCopies } from './leak.ts';

/**
 * The spoken line (ADR 0001): the text in double quotes, else the whole input. One regex, no LLM.
 * Straight and curly double quotes both count. An idea with several quoted parts speaks all of
 * them, in order, joined by a space.
 */

export const LINE_PLACEHOLDER = '[LINE]';

const QUOTED = /["“”]([^"“”]+)["“”]/g;

export type ParsedLine = {
  /** The exact words to speak. */
  line: string;
  /** The quoted parts the line is made of; the whole line when there are no quotes. */
  parts: string[];
  /**
   * The idea with every quoted part, and every copy of one, replaced by [LINE]: what the LLM sees
   * when the idea has quotes. With no quotes it is only [LINE], and `script` sends the line itself (ADR 0014).
   */
  maskedIdea: string;
  /** True when the idea had quotes; false when the whole idea is the line. */
  quoted: boolean;
};

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function parseLine(idea: string): ParsedLine {
  const parts = [...idea.matchAll(QUOTED)].map((m) => collapse(m[1] ?? '')).filter((p) => p.length > 0);
  if (parts.length > 0) {
    // Copies outside the quotes are masked too. Longest part first, so a short part inside a long
    // one doesn't break the long one's copy up.
    let masked = idea.replace(QUOTED, LINE_PLACEHOLDER);
    for (const part of [...parts].sort((a, b) => b.length - a.length)) {
      masked = masked
        .split(LINE_PLACEHOLDER)
        .map((segment) => maskCopies(segment, part, LINE_PLACEHOLDER))
        .join(LINE_PLACEHOLDER);
    }
    return { line: parts.join(' '), parts, maskedIdea: collapse(masked), quoted: true };
  }
  const line = collapse(idea);
  return { line, parts: [line], maskedIdea: LINE_PLACEHOLDER, quoted: false };
}

/** True when a masked idea still holds a copy of some part. parseLine makes this impossible. */
export function maskLeaks(maskedIdea: string, parts: string[]): boolean {
  return maskedIdea
    .split(LINE_PLACEHOLDER)
    .some((segment) => parts.some((part) => containsLine(segment, part)));
}

/**
 * Sentence count for the ingest check (the idea is 1–3 sentences). A sentence ends with . ! ? or …
 * outside quotes; text after the last end mark counts as one more sentence.
 */
export function countSentences(idea: string): number {
  const outside = idea
    .replace(QUOTED, 'Q')
    .replace(/\b(Mr|Mrs|Ms|Dr|St|Jr|Sr|Prof|vs|etc|e\.g|i\.e)\./gi, '$1');
  const ends = outside.match(/[.!?…]+(?=\s|$)/g)?.length ?? 0;
  const trailing = /[.!?…]\s*$/.test(outside.trim()) ? 0 : 1;
  return Math.max(1, ends + (outside.trim().length > 0 ? trailing : 0));
}
