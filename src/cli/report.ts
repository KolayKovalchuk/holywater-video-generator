import { parseArgs } from 'node:util';
import { InputError } from '../core/errors.ts';
import { runReport } from '../report/run-report.ts';
import { EXIT, loadCliConfig, openRuntime, runCli } from './common.ts';

const USAGE = `Usage: pnpm report <runId>

Prints the whole flow of one run as Markdown, from the database: every stage, every attempt and
every verdict. It changes nothing and needs no keys. generate, resume and review also save one to
runs/<runId>/report_<UTC time>.md, which is the run as it was then; this command reads it now.`;

await runCli(async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { help: { type: 'boolean', short: 'h', default: false } },
  });
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return EXIT.done;
  }
  const runId = positionals[0];
  if (!runId) throw new InputError(`No run ID given.\n\n${USAGE}`);
  // Mock mode: nothing is generated here, so a real run needs no keys to be read.
  const rt = await openRuntime(loadCliConfig(), 'mock');
  const report = await runReport(rt, runId);
  // Wait for the write: runCli ends with process.exit, which would cut off a piped report.
  await new Promise<void>((resolve, reject) => {
    process.stdout.write(report, (error) => (error ? reject(error) : resolve()));
  });
  return EXIT.done;
});
