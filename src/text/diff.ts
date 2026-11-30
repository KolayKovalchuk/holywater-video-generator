import { normaliseText } from './normalise.ts';

/**
 * Word diff between the expected tokens (the line) and the heard tokens (the transcript).
 * A minimum-edit alignment; the verbatim check passes only with zero edits. The same alignment
 * maps line words to transcript words for subtitle timing (ADR 0013).
 */

export type DiffOp =
  | { op: 'equal'; expected: string; actual: string; e: number; a: number }
  | { op: 'sub'; expected: string; actual: string; e: number; a: number }
  | { op: 'del'; expected: string; e: number }
  | { op: 'ins'; actual: string; a: number };

export type WordDiff = {
  match: boolean;
  edits: number;
  expected: string[];
  actual: string[];
  ops: DiffOp[];
};

export function alignTokens(expected: string[], actual: string[]): DiffOp[] {
  const n = expected.length;
  const m = actual.length;
  // dp[i][j] = edits to turn expected[0..i) into actual[0..j)
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = 0; i <= n; i++) dp[i]![0] = i;
  for (let j = 0; j <= m; j++) dp[0]![j] = j;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const same = expected[i - 1] === actual[j - 1];
      dp[i]![j] = Math.min(dp[i - 1]![j - 1]! + (same ? 0 : 1), dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1);
    }
  }
  const ops: DiffOp[] = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0) {
      const same = expected[i - 1] === actual[j - 1];
      if (dp[i]![j] === dp[i - 1]![j - 1]! + (same ? 0 : 1)) {
        ops.push({
          op: same ? 'equal' : 'sub',
          expected: expected[i - 1]!,
          actual: actual[j - 1]!,
          e: i - 1,
          a: j - 1,
        });
        i--;
        j--;
        continue;
      }
    }
    if (i > 0 && dp[i]![j] === dp[i - 1]![j]! + 1) {
      ops.push({ op: 'del', expected: expected[i - 1]!, e: i - 1 });
      i--;
    } else {
      ops.push({ op: 'ins', actual: actual[j - 1]!, a: j - 1 });
      j--;
    }
  }
  return ops.reverse();
}

export function diffTokens(expected: string[], actual: string[]): WordDiff {
  const ops = alignTokens(expected, actual);
  const edits = ops.filter((o) => o.op !== 'equal').length;
  return { match: edits === 0, edits, expected, actual, ops };
}

/**
 * The verbatim check: normalise both sides, then require an exact token match. A line with no
 * words never matches, so silence can't pass.
 */
export function verbatimDiff(line: string, transcript: string): WordDiff {
  const diff = diffTokens(normaliseText(line), normaliseText(transcript, { dropBracketed: true }));
  return { ...diff, match: diff.match && diff.expected.length > 0 };
}

/** One-line rendering: `the [-quick-] brown {+big+} fox [-dog->hog]`. */
export function renderDiff(diff: WordDiff): string {
  return diff.ops
    .map((o) => {
      switch (o.op) {
        case 'equal':
          return o.expected;
        case 'sub':
          return `[${o.expected}->${o.actual}]`;
        case 'del':
          return `[-${o.expected}-]`;
        default:
          return `{+${o.actual}+}`;
      }
    })
    .join(' ');
}
