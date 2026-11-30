import type { EvalKind, RunMetrics } from './metrics.ts';

/**
 * The eval report in markdown. Its last line is a hidden block with the label and the run IDs, so
 * `pnpm eval:compare` can recompute every number from the database instead of trusting the text.
 */

export type ReportMeta = {
  label: string;
  kind: EvalKind;
  mode: 'real' | 'mock';
  date: string;
  models: Record<string, string>;
  falseFailure: { reviews: number; approved: number };
};

export type RunList = {
  label: string;
  kind: EvalKind;
  runs: { id: string; runId: string; wallMs: number | null }[];
};

const BLOCK = /<!-- eval-runs: (\{.*\}) -->/;

export function parseRunList(markdown: string): RunList {
  const m = BLOCK.exec(markdown);
  if (!m?.[1]) throw new Error('no eval-runs block in this report');
  return JSON.parse(m[1]) as RunList;
}

const pct = (n: number, d: number) => (d === 0 ? 'n/a' : `${Math.round((100 * n) / d)}% (${n}/${d})`);
const usd = (x: number) => `$${x.toFixed(4)}`;
const sec = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n+/g, ' ');

export type Summary = {
  runs: number;
  done: number;
  lineOk: [number, number];
  verbatim: [number, number];
  length: [number, number];
  scriptFirstTry: [number, number];
  costTotal: number;
  unpricedCalls: number;
  costPerVideo: number;
  wallPerRun: number;
};

export function summarise(metrics: RunMetrics[]): Summary {
  const count = (pred: (m: RunMetrics) => boolean | null): [number, number] => {
    const known = metrics.filter((m) => pred(m) !== null);
    return [known.filter((m) => pred(m) === true).length, known.length];
  };
  const done = metrics.filter((m) => m.status === 'done' || m.status === 'script-done');
  const costTotal = metrics.reduce((s, m) => s + m.costUsd, 0);
  return {
    runs: metrics.length,
    done: done.length,
    lineOk: count((m) => m.lineOk),
    verbatim: count((m) => m.verbatimPass),
    length: count((m) => m.lengthPass),
    scriptFirstTry: count((m) => m.scriptFirstTry),
    costTotal,
    unpricedCalls: metrics.reduce((n, m) => n + m.unpricedCalls, 0),
    costPerVideo: done.length ? done.reduce((s, m) => s + m.costUsd, 0) / done.length : 0,
    wallPerRun: avg(metrics.filter((m) => m.wallMs !== null).map((m) => m.wallMs!)),
  };
}

function stageTable(metrics: RunMetrics[]): string[] {
  const stages = ['script', 'tts', 'verify_audio', 'video'];
  const lines = [
    '| Stage | Attempts (avg / max per run) | Failed attempts | Latency per attempt (avg) | Cost per run (avg) |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const s of stages) {
    const st = metrics.map((m) => m.stages[s]!).filter(Boolean);
    const attempts = st.map((x) => x.attempts);
    const totalAttempts = attempts.reduce((a, b) => a + b, 0);
    if (totalAttempts === 0) continue;
    lines.push(
      `| ${s} | ${avg(attempts).toFixed(2)} / ${Math.max(...attempts)} | ${st.reduce((a, x) => a + x.failed, 0)} | ` +
        `${sec(st.reduce((a, x) => a + x.latencyMs, 0) / totalAttempts)} | ${usd(avg(st.map((x) => x.costUsd)))} |`,
    );
  }
  return lines;
}

export function renderReport(
  meta: ReportMeta,
  ideas: { id: string; case: string }[],
  metrics: RunMetrics[],
): string {
  const s = summarise(metrics);
  const byId = new Map(ideas.map((i) => [i.id, i]));
  const out: string[] = [];
  out.push(`# Eval report: ${meta.label}`);
  out.push('');
  out.push(
    `${meta.date} · ${meta.mode === 'mock' ? 'MOCK providers (offline, no real model output)' : 'real providers'} · ` +
      `${meta.kind === 'script' ? 'script stage only' : 'full pipeline'} · unattended (--no-review)`,
  );
  out.push('');
  out.push(
    `Models: ${Object.entries(meta.models)
      .map(([k, v]) => `${k} \`${v}\``)
      .join(', ')}.`,
  );
  out.push('Costs are list-price estimates recorded in `generation_jobs`; mock runs cost $0.');
  out.push('');
  out.push('## Summary');
  out.push('');
  out.push('| Metric | Value |');
  out.push('| --- | --- |');
  out.push(`| Runs finished | ${pct(s.done, s.runs)} |`);
  out.push(`| Spoken line extracted as expected (regex) | ${pct(...s.lineOk)} |`);
  out.push(`| Script valid on the first try | ${pct(...s.scriptFirstTry)} |`);
  if (meta.kind === 'full') {
    out.push(`| Verbatim pass (STT matched a take within the cap) | ${pct(...s.verbatim)} |`);
    out.push(`| Length pass (final file 8–30 s) | ${pct(...s.length)} |`);
    out.push(`| Cost per finished video (avg) | ${usd(s.costPerVideo)} |`);
  }
  out.push(`| Cost, whole eval | ${usd(s.costTotal)} |`);
  if (s.unpricedCalls) out.push(`| Calls with no known price (not in the costs) | ${s.unpricedCalls} |`);
  out.push(`| Wall time per run (avg) | ${sec(s.wallPerRun)} |`);
  const ff = meta.falseFailure;
  out.push(
    `| STT false-failure rate (human reviews that approved the take, all recorded runs) | ${pct(ff.approved, ff.reviews)} |`,
  );
  out.push('');
  out.push('## Per stage');
  out.push('');
  out.push(...stageTable(metrics));
  out.push('');
  out.push('## Per idea');
  out.push('');
  if (meta.kind === 'full') {
    out.push('| Idea | Case | Result | TTS takes | Video tries | Shots | Length | Cost | Time |');
    out.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const m of metrics) {
      const result =
        m.status === 'done'
          ? `done, ${m.label}`
          : m.status === 'failed'
            ? `failed: ${cell((m.error ?? '').split('\n')[0] ?? '')}`
            : m.status;
      out.push(
        `| ${m.id} | ${cell(byId.get(m.id)?.case ?? '')} | ${result} | ${m.ttsTakes} | ${m.videoTries} | ` +
          `${m.shotCount ?? '–'} | ${m.durationS === null ? '–' : `${m.durationS.toFixed(1)} s`} | ${usd(m.costUsd)} | ` +
          `${m.wallMs === null ? '–' : sec(m.wallMs)} |`,
      );
    }
  } else {
    out.push('| Idea | Case | Result | Script tries | Cost |');
    out.push('| --- | --- | --- | --- | --- |');
    for (const m of metrics) {
      const result =
        m.status === 'failed' ? `failed: ${cell((m.error ?? '').split('\n')[0] ?? '')}` : 'script written';
      out.push(
        `| ${m.id} | ${cell(byId.get(m.id)?.case ?? '')} | ${result} | ${m.scriptAttempts} | ${usd(m.costUsd)} |`,
      );
    }
  }
  out.push('');
  out.push('## Shot prompts');
  out.push('');
  out.push(
    'What the LLM wrote for each idea (it never saw the line), for reading side by side across versions.',
  );
  for (const m of metrics) {
    if (!m.script) continue;
    out.push('');
    out.push(`**${m.id}.** ${cell(m.script.characterAndSetting)}`);
    m.script.shots.forEach((shot, i) => {
      out.push(`${i + 1}. ${cell(shot)}`);
    });
  }
  out.push('');
  const list: RunList = {
    label: meta.label,
    kind: meta.kind,
    runs: metrics.map((m) => ({ id: m.id, runId: m.runId, wallMs: m.wallMs })),
  };
  out.push(`<!-- eval-runs: ${JSON.stringify(list)} -->`);
  return `${out.join('\n')}\n`;
}

export function renderComparison(a: { label: string; s: Summary }, b: { label: string; s: Summary }): string {
  const row = (name: string, x: string, y: string) => `| ${name} | ${x} | ${y} |`;
  return [
    `# Eval comparison: ${a.label} vs ${b.label}`,
    '',
    'Recomputed from `generation_jobs`, `verify_decisions` and the Mastra snapshots for the run IDs in each report.',
    '',
    `| Metric | ${a.label} | ${b.label} |`,
    '| --- | --- | --- |',
    row('Runs finished', pct(a.s.done, a.s.runs), pct(b.s.done, b.s.runs)),
    row('Script valid on the first try', pct(...a.s.scriptFirstTry), pct(...b.s.scriptFirstTry)),
    row('Verbatim pass', pct(...a.s.verbatim), pct(...b.s.verbatim)),
    row('Length pass', pct(...a.s.length), pct(...b.s.length)),
    row('Cost per finished video (avg)', usd(a.s.costPerVideo), usd(b.s.costPerVideo)),
    row('Cost, whole eval', usd(a.s.costTotal), usd(b.s.costTotal)),
    row('Calls with no known price (not in the costs)', String(a.s.unpricedCalls), String(b.s.unpricedCalls)),
    row('Wall time per run (avg)', sec(a.s.wallPerRun), sec(b.s.wallPerRun)),
    '',
    'Which shot prompts read better is a human judgement: compare the "Shot prompts" sections of the two reports.',
    '',
  ].join('\n');
}
