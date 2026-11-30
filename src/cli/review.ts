import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { InputError } from '../core/errors.ts';
import { checkFfmpeg } from '../media/index.ts';
import { peekRun, reviewRun } from '../workflow/runs.ts';
import type { ReviewResume } from '../workflow/schemas.ts';
import { finishRun, loadCliConfig, openRuntimeForRun, printOutcome, runCli } from './common.ts';

const USAGE = `Usage: pnpm review <runId> [--decision approve|regenerate|fail] [--note "<text>"]

Shows the word diff and the path of the voiceover take that stopped at the verify cap, then
resumes the run with your decision (ADR 0009):
  approve      continue with this take; it is labelled "human-verified"
  regenerate   one more automatic round of TTS takes
  fail         end the run with the diff report
Without --decision it asks interactively.`;

const DECISIONS = ['approve', 'regenerate', 'fail'] as const;

await runCli(async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      decision: { type: 'string' },
      note: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const runId = positionals[0];
  if (!runId) throw new InputError(`No run ID given.\n\n${USAGE}`);
  const config = loadCliConfig();
  await checkFfmpeg();
  const rt = await openRuntimeForRun(config, runId);

  const current = await peekRun(rt, runId);
  if (current.status === 'active') {
    throw new InputError(`Run ${runId} is still running or was interrupted; use pnpm resume ${runId}.`);
  }
  if (current.status !== 'suspended') {
    process.stdout.write(`Run ${runId} is not waiting for review.\n`);
    return printOutcome(current);
  }
  const t = current.review.take;
  const show = (s = '') => process.stdout.write(`${s}\n`);
  show(`Run ${runId}: voiceover review (round ${current.review.round})`);
  show(`  line:  ${current.review.line}`);
  show(`  heard: ${t.transcript}`);
  show(`  diff:  ${t.diffText}`);
  show('         ([-word-] missing, {+word+} added, [a->b] swapped)');
  show(`  audio: ${t.audioPath}`);
  show();

  let decision = values.decision;
  let note = values.note;
  if (!decision) {
    if (!process.stdin.isTTY) throw new InputError('No --decision given and no terminal to ask in.');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    decision = (await rl.question('Decision [approve / regenerate / fail]: ')).trim().toLowerCase();
    if (note === undefined) note = (await rl.question('Note (optional): ')).trim() || undefined;
    rl.close();
  }
  if (!DECISIONS.includes(decision as (typeof DECISIONS)[number])) {
    throw new InputError(`Decision must be one of: ${DECISIONS.join(', ')}.`);
  }
  const resume: ReviewResume = { decision: decision as ReviewResume['decision'], ...(note ? { note } : {}) };
  const outcome = await reviewRun(rt, runId, resume);
  return finishRun(rt, outcome);
});
