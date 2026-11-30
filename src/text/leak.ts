import { normaliseText } from './normalise.ts';

/**
 * True when `text` contains the line's words as one contiguous run, after normalisation.
 * Used to fail a script attempt whose output contains the line, and to guard video prompts.
 */
export function containsLine(text: string, line: string): boolean {
  const needle = normaliseText(line);
  if (needle.length === 0) return false;
  const hay = normaliseText(text);
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (hay[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}
