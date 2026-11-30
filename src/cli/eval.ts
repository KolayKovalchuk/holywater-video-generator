import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { runSettingsFrom } from '../config/config.ts';
import { InputError } from '../core/errors.ts';
import { loadIdeas } from '../eval/ideas.ts';
import { type EvalKind, type RunMetrics, runMetrics, sttFalseFailureRate } from '../eval/metrics.ts';
import { renderReport, summarise } from '../eval/report.ts';
import { newRunId } from '../workflow/paths.ts';
import { startRun } from '../workflow/runs.ts';
import { traceOptions } from '../workflow/tracing.ts';
import { EXIT, loadCliConfig, openRuntime, preflight, runCli } from './common.ts';

const USAGE = `Usage: pnpm eval [options]

Runs the eval set unattended (always --no-review: it never suspends) and writes a markdown report.

Options:
  --label <name>     Report name (default: "baseline"); written to evals/report-<name>.md
  --ideas <file>     Eval set (default: evals/ideas.json)
  --only <ids>       Comma-separated idea IDs to run
  --script-only      Run only ingest, parse_line and script (compare LLMs for cents)
  --resolution <r>   Video resolution (default from VIDEO_RESOLUTION, 360p)
  --mock             Offline, with mocked models: checks the harness, measures nothing real
  --out <file>       Report path (overrides --label's default)`;

await runCli(async () => {
  const { values } = parseArgs({
    options: {
      label: { type: 'string', default: 'baseline' },
      ideas: { type: 'string', default: 'evals/ideas.json' },
      only: { type: 'string' },
      'script-only': { type: 'boolean', default: false },
      resolution: { type: 'string' },
      mock: { type: 'boolean', default: false },
      out: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (!/^[a-z0-9._-]+$/i.test(values.label))
    throw new InputError('--label may use letters, digits, . _ - only');
  const mode = values.mock ? 'mock' : 'real';
  const kind: EvalKind = values['script-only'] ? 'script' : 'full';
  const config = loadCliConfig({ VIDEO_RESOLUTION: values.resolution });
  await preflight(config, mode);
  let ideas = await loadIdeas(values.ideas);
  if (values.only) {
    const ids = new Set(values.only.split(',').map((s) => s.trim()));
    ideas = ideas.filter((i) => ids.has(i.id));
    if (ideas.length === 0) throw new InputError(`No ideas match --only ${values.only}`);
  }

  const rt = await openRuntime(config, mode);
  const options = { review: false, subtitles: true, reuseGenerations: false };
  const metrics: RunMetrics[] = [];
  for (const [n, idea] of ideas.entries()) {
    process.stderr.write(`\n[eval ${n + 1}/${ideas.length}] ${idea.id}: ${idea.case}\n`);
    const started = Date.now();
    let runId: string;
    if (kind === 'full') {
      runId = (await startRun(rt, idea.idea, options)).runId;
    } else {
      const run = await rt.scriptWorkflow.createRun({ runId: newRunId() });
      runId = run.runId;
      await run.start({
        inputData: { idea: idea.idea, settings: runSettingsFrom(config, options, mode) },
        tracingOptions: traceOptions(runId, mode),
      });
    }
    const m = await runMetrics(
      rt,
      { id: idea.id, runId, expectedLine: idea.expectedLine, wallMs: Date.now() - started },
      kind,
    );
    metrics.push(m);
    process.stderr.write(`[eval] ${idea.id}: ${m.status}${m.error ? ` (${m.error.split('\n')[0]})` : ''}\n`);
  }

  const report = renderReport(
    {
      label: values.label,
      kind,
      mode,
      date: new Date().toISOString().slice(0, 16).replace('T', ' '),
      models:
        kind === 'script'
          ? { LLM: config.LLM_MODEL }
          : {
              LLM: config.LLM_MODEL,
              TTS: config.TTS_MODEL,
              STT: config.STT_MODEL,
              video: `${config.VIDEO_MODEL} ${config.VIDEO_RESOLUTION}`,
            },
      falseFailure: await sttFalseFailureRate(rt),
    },
    ideas,
    metrics,
  );
  const out = values.out ?? path.join('evals', `report-${values.label}.md`);
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, report);
  const s = summarise(metrics);
  process.stdout.write(`\nEval "${values.label}": ${s.done}/${s.runs} finished. Report: ${out}\n`);
  return metrics.every((m) => m.status === 'done' || m.status === 'script-done') ? EXIT.done : EXIT.failed;
});
