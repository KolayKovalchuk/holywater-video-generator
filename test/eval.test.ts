import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadIdeas } from '../src/eval/ideas.ts';
import { runMetrics, sttFalseFailureRate } from '../src/eval/metrics.ts';
import { parseRunList, renderReport, summarise } from '../src/eval/report.ts';
import { parseLine } from '../src/text/line.ts';
import { startRun } from '../src/workflow/runs.ts';
import type { Runtime } from '../src/workflow/runtime.ts';
import { cleanup, mockRuntime, NO_REVIEW_OPTS, tempDir } from './helpers.ts';

describe('eval harness (mock providers)', () => {
  let dir: string;
  let rt: Runtime;
  beforeAll(async () => {
    dir = await tempDir('hw-eval-');
    rt = await mockRuntime(dir, { faults: { speech: { '1': 'drop', '2': 'drop' } } });
  });
  afterAll(async () => {
    await rt.close();
    await cleanup(dir);
  });

  it('every eval idea yields its expected line', async () => {
    const ideas = await loadIdeas(path.join(import.meta.dirname, '..', 'evals', 'ideas.json'));
    expect(ideas.length).toBeGreaterThanOrEqual(6);
    expect(ideas.length).toBeLessThanOrEqual(8);
    for (const i of ideas) expect(parseLine(i.idea).line, i.id).toBe(i.expectedLine);
  });

  it('writes a report whose run list round-trips and whose numbers come from the database', async () => {
    const ideas = [
      { id: 'fails-verify', case: 'two bad takes', idea: 'He says "Keep the lights off tonight."' },
      { id: 'passes', case: 'clean take', idea: 'She says "The train leaves at nine."' },
    ];
    const metrics = [];
    for (const i of ideas) {
      const out = await startRun(rt, i.idea, NO_REVIEW_OPTS);
      metrics.push(
        await runMetrics(rt, { id: i.id, runId: out.runId, expectedLine: parseLine(i.idea).line, wallMs: 1 }),
      );
    }
    expect(metrics.map((m) => [m.id, m.status, m.verbatimPass])).toEqual([
      ['fails-verify', 'failed', false],
      ['passes', 'done', true],
    ]);
    const s = summarise(metrics);
    expect(s.verbatim).toEqual([1, 2]);
    expect(s.length).toEqual([1, 1]);

    const md = renderReport(
      {
        label: 't',
        kind: 'full',
        mode: 'mock',
        date: 'now',
        models: { LLM: 'mock' },
        falseFailure: await sttFalseFailureRate(rt),
      },
      ideas,
      metrics,
    );
    expect(md).toContain('| Verbatim pass (STT matched a take within the cap) | 50% (1/2) |');
    // A resumed job has no latency: it must not pull the average down as a 0.
    const [m] = metrics.slice(-1);
    const row = (await rt.jobs.listByRun(m!.runId)).find((r) => r.stage === 'video')!;
    await rt.jobs.update(row.id, { latency_ms: 4_000 });
    const resumed = await startRun(rt, ideas[1]!.idea, NO_REVIEW_OPTS);
    const other = (await rt.jobs.listByRun(resumed.runId)).find((r) => r.stage === 'video')!;
    const recompute = async (latency: number | null) => {
      await rt.jobs.update(other.id, { latency_ms: latency });
      const ms = [];
      for (const runId of [m!.runId, resumed.runId]) ms.push(await runMetrics(rt, { id: 'x', runId }));
      const meta = { label: 't', kind: 'full', mode: 'mock', date: 'now', models: {} } as const;
      return renderReport({ ...meta, falseFailure: { reviews: 0, approved: 0 } }, [], ms);
    };
    expect(await recompute(null)).toContain('| video | 1.00 / 1 | 0 | 4.0 s |');
    expect(await recompute(2_000)).toContain('| video | 1.00 / 1 | 0 | 3.0 s |');

    const list = parseRunList(md);
    expect(list.runs.map((r) => r.runId)).toEqual(metrics.map((m) => m.runId));
  });
});
