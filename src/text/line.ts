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
  /** The idea with every quoted part replaced by [LINE]. This is all the LLM ever sees. */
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
    let masked = idea.replace(QUOTED, LINE_PLACEHOLDER);
    // The same words repeated outside the quotes are masked too, so they never reach the LLM.
    for (const part of parts) {
      const escaped = part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (part.split(/\s+/).length > 1) masked = masked.replace(new RegExp(escaped, 'gi'), LINE_PLACEHOLDER);
    }
    return { line: parts.join(' '), maskedIdea: collapse(masked), quoted: true };
  }
  return { line: collapse(idea), maskedIdea: LINE_PLACEHOLDER, quoted: false };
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
