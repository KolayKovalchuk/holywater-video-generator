import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { InputError } from '../core/errors.ts';
import { runMetrics } from '../eval/metrics.ts';
import { parseRunList, renderComparison, summarise } from '../eval/report.ts';
import { loadCliConfig, openRuntime, runCli } from './common.ts';

const USAGE = `Usage: pnpm eval:compare <reportA.md> <reportB.md> [--out <file>]

Compares two eval reports. The numbers are recomputed from the database for the run IDs each
report lists, so both reports must come from runs in this checkout's runs/mastra.db.`;

await runCli(async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { out: { type: 'string' }, help: { type: 'boolean', short: 'h', default: false } },
  });
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const [fileA, fileB] = positionals;
  if (!fileA || !fileB) throw new InputError(`Two report files are needed.\n\n${USAGE}`);
  const config = loadCliConfig();
  const rt = await openRuntime(config, 'mock');
  const load = async (file: string) => {
    const list = parseRunList(await readFile(file, 'utf8'));
    const metrics = [];
    for (const r of list.runs) metrics.push(await runMetrics(rt, r, list.kind));
    return { label: list.label, s: summarise(metrics) };
  };
  const md = renderComparison(await load(fileA), await load(fileB));
  if (values.out) await writeFile(values.out, md);
  process.stdout.write(md);
  return 0;
});
