import { parseArgs } from 'node:util';
import { InputError } from '../core/errors.ts';
import { checkFfmpeg } from '../media/index.ts';
import { resumeRun } from '../workflow/runs.ts';
import { loadCliConfig, openRuntimeForRun, printOutcome, runCli } from './common.ts';

const USAGE = `Usage: pnpm resume <runId> [--retry]

Continues a run:
- interrupted (the process was killed): restarts it from the interrupted step. Paid jobs with a
  stored request_id are polled, never submitted again. The killed process held a lease on the
  run; it expires within about 15 s, so the command may wait that long first.
- failed: re-runs it from the failed step. Finished paid jobs are reused, not paid again.
  Two kinds of failure need --retry, because it costs money: a loop that used up its tries gets a
  new set of them, and a job whose submit got no reply is submitted again (it may be paid twice).
- suspended: prints the review details (use pnpm review).`;

await runCli(async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      retry: { type: 'boolean', default: false },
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
  const outcome = await resumeRun(rt, runId, {
    retry: values.retry,
    onWait: (msg) => process.stderr.write(`${msg}\n`),
  });
  return printOutcome(rt, outcome);
});
