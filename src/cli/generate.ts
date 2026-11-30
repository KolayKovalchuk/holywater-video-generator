import { parseArgs } from 'node:util';
import { InputError } from '../core/errors.ts';
import { startRun } from '../workflow/runs.ts';
import { validateIdea } from '../workflow/steps/ingest.ts';
import { loadCliConfig, openRuntime, preflight, printOutcome, runCli } from './common.ts';

const USAGE = `Usage: pnpm generate "<idea>" [options]

Makes one 8–30 s vertical video from a 1–3 sentence idea. The text in double quotes is spoken
word for word; with no quotes, the whole idea is spoken.

Options:
  --no-review           At the verify cap, fail instead of suspending for a human review
  --no-subtitles        Do not burn in subtitles
  --reuse-generations   Dev only: reuse finished paid jobs with the same inputs from earlier runs
  --resolution <r>      Video resolution, e.g. 360p (default from VIDEO_RESOLUTION) or 1080p
  --mock                Offline run with every model mocked: no keys, nothing is paid
  -h, --help            Show this help

Exit codes: 0 done, 1 failed, 2 bad input or config, 3 suspended for review.`;

await runCli(async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'no-review': { type: 'boolean', default: false },
      'no-subtitles': { type: 'boolean', default: false },
      'reuse-generations': { type: 'boolean', default: false },
      resolution: { type: 'string' },
      mock: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const idea = positionals.join(' ').trim();
  if (!idea) throw new InputError(`No idea given.\n\n${USAGE}`);
  const problem = validateIdea(idea);
  if (problem) throw new InputError(problem);

  const mode = values.mock ? 'mock' : 'real';
  const config = loadCliConfig({ VIDEO_RESOLUTION: values.resolution });
  await preflight(config, mode);
  const rt = await openRuntime(config, mode);
  const outcome = await startRun(rt, idea, {
    review: !values['no-review'],
    subtitles: !values['no-subtitles'],
    reuseGenerations: values['reuse-generations'],
  });
  return printOutcome(outcome);
});
