import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMastraLlm } from '../src/providers/llm/mastra-llm.ts';
import { resumeRun, reviewRun, startRun } from '../src/workflow/runs.ts';
import { cleanup, IDEA_QUOTED, mockRuntime, NO_REVIEW_OPTS, REVIEW_OPTS, tempDir } from './helpers.ts';

/** Traces (ADR 0017): complete for every pass and paid call, with no line in LLM spans, and never in the way of a run. */

type Span = {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  spanType: string;
  error: string | null;
  meta: Record<string, unknown>;
  all: string;
};

async function readSpans(dir: string): Promise<Span[]> {
  const db = createClient({ url: `file:${path.join(dir, 'mastra.db')}` });
  const { rows } = await db.execute(
    `SELECT traceId, spanId, parentSpanId, name, spanType, json(error) error, json(metadata) meta,
            json(input) i, json(output) o, json(attributes) a FROM mastra_ai_spans ORDER BY startedAt`,
  );
  db.close();
  return rows.map((r) => ({
    ...(r as unknown as Span),
    meta: JSON.parse((r.meta as string | null) ?? '{}'),
    all: [r.i, r.o, r.a, r.meta, r.error].join(' '),
  }));
}
const calls = (spans: Span[]) => spans.filter((s) => s.meta.job_id);
const steps = (spans: Span[], id: string) => spans.filter((s) => s.name === `workflow step: '${id}'`);

describe('tracing', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await tempDir('hw-trace-');
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await cleanup(dir);
  });

  it('keeps every pass of a loop and one span per paid call, under its step', async () => {
    const rt = await mockRuntime(dir, { faults: { speech: { '1': 'drop' } } });
    const { runId } = await startRun(rt, IDEA_QUOTED, NO_REVIEW_OPTS);
    const jobs = await rt.jobs.listByRun(runId);
    await rt.close();
    const spans = await readSpans(dir);
    expect(new Set(spans.map((s) => s.traceId)).size).toBe(1);
    expect(spans.find((s) => !s.parentSpanId)!.name).toBe(`run ${runId} (mock)`);
    expect(steps(spans, 'tts')).toHaveLength(2);
    expect(steps(spans, 'verify_audio')).toHaveLength(2);
    // Each job row has exactly one span, and it holds the row's ID and status.
    expect(
      calls(spans)
        .map((s) => [s.meta.job_id, s.meta.status])
        .sort(),
    ).toEqual(jobs.map((j) => [j.id, j.status]).sort());
    for (const s of calls(spans)) {
      const parent = spans.find((p) => p.spanId === s.parentSpanId)!;
      expect(parent.name).toBe(`workflow step: '${jobs.find((j) => j.id === s.meta.job_id)!.stage}'`);
    }
  });

  it('marks a failed paid call, although its step succeeds', async () => {
    const rt = await mockRuntime(dir);
    const video = rt.providers.video(rt.config.VIDEO_MODEL);
    await rt.close();
    const faults = { failJobs: { [video.endpointId]: [1] } };
    const rt2 = await mockRuntime(dir, { faults: faults as never });
    expect((await startRun(rt2, IDEA_QUOTED, NO_REVIEW_OPTS)).status).toBe('done');
    await rt2.close();
    const spans = await readSpans(dir);
    const tries = calls(spans).filter((s) => s.name.startsWith('video shot 1 try'));
    expect(tries.map((s) => [s.meta.status, s.error !== null])).toEqual([
      ['failed', true],
      ['done', false],
    ]);
    expect(steps(spans, 'video').every((s) => s.error === null)).toBe(true);
  });

  it('a review continues the trace, a retry starts a new one, and both carry the run ID', async () => {
    const faults = { speech: { '1': 'drop', '2': 'drop' } } as const;
    const rt = await mockRuntime(dir, { faults });
    const suspended = await startRun(rt, IDEA_QUOTED, REVIEW_OPTS);
    expect(suspended.status).toBe('suspended');
    expect((await reviewRun(rt, suspended.runId, { decision: 'approve' })).status).toBe('done');
    await rt.close();
    expect(new Set((await readSpans(dir)).map((s) => s.traceId)).size).toBe(1);

    const dir2 = path.join(dir, 'retry');
    const rt2 = await mockRuntime(dir2, { faults });
    const failed = await startRun(rt2, IDEA_QUOTED, NO_REVIEW_OPTS);
    expect((await resumeRun(rt2, failed.runId, { retry: true })).status).toBe('done');
    await rt2.close();
    const spans = await readSpans(dir2);
    const roots = spans.filter((s) => !s.parentSpanId);
    expect(roots.map((s) => s.name)).toEqual(Array(2).fill(`run ${failed.runId} (mock)`));
    expect(new Set(roots.map((s) => s.traceId)).size).toBe(2);
  });

  it('records the LLM call, its tokens and a rejected answer, with no line, key or cost in it', async () => {
    const good = {
      characterAndSetting: 'A tired detective of fifty in a grey coat, in a diner at night.',
      shots: [
        { prompt: 'He looks at the rain on the window and does not move.' },
        { prompt: 'The camera moves closer while the light of a car passes.' },
      ],
    };
    let n = 0;
    const answer = () => (++n === 1 ? { characterAndSetting: 42, note: 'the rejected answer' } : good);
    vi.stubGlobal('fetch', async () => {
      const message = {
        id: 'm',
        type: 'message',
        role: 'assistant',
        model: 'claude-haiku-5-5',
        content: [{ type: 'text', text: JSON.stringify(answer()) }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 321, output_tokens: 45 },
      };
      return new Response(JSON.stringify(message), { headers: { 'content-type': 'application/json' } });
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const llm = createMastraLlm('anthropic/claude-haiku-5-5', { effort: 'low' }, 'sk-test-secret');
    const rt = await mockRuntime(dir, { llm });
    expect((await startRun(rt, IDEA_QUOTED, NO_REVIEW_OPTS)).status).toBe('done');
    await rt.close();
    const spans = await readSpans(dir);
    const llmSpans = spans.filter((s) => /^(agent|model)_/.test(s.spanType));
    expect(new Set(spans.map((s) => s.traceId)).size).toBe(1);
    const runs = llmSpans.filter((s) => s.spanType === 'agent_run');
    const parents = runs.map((s) => spans.find((p) => p.spanId === s.parentSpanId)!);
    expect(parents.map((p) => [p.name, p.meta.status])).toEqual([
      ['script try 1', 'failed'],
      ['script try 2', 'done'],
    ]);
    const generations = llmSpans.filter((s) => s.spanType === 'model_generation');
    for (const g of generations) expect(g.all).toMatch(/"inputTokens":321.*"outputTokens":45/);
    expect(generations[0]!.all).toContain('the rejected answer');
    // A quoted line never reaches the LLM, so it is in none of the LLM's spans.
    for (const s of llmSpans) expect(s.all).not.toMatch(/never partners|just never noticed/i);
    for (const s of spans) expect(s.all).not.toMatch(/sk-test-secret|estimatedCost/);
  });

  it('a run finishes even if no span can be saved', async () => {
    const rt = await mockRuntime(dir);
    const store = (await rt.mastra.getStorage()!.getStore('observability'))!;
    const fail = vi.fn(async () => {
      throw new Error('disk full');
    });
    for (const m of ['createSpan', 'batchCreateSpans', 'updateSpan', 'batchUpdateSpans'] as const) {
      Object.assign(store, { [m]: fail });
    }
    expect((await startRun(rt, IDEA_QUOTED, NO_REVIEW_OPTS)).status).toBe('done');
    await rt.close();
    expect(fail).toHaveBeenCalled();
    expect(await readSpans(dir)).toEqual([]);
  }, 60_000);

  it('the CLI saves the last spans before it exits', async () => {
    const child = spawn(
      process.execPath,
      [
        '--disable-warning=ExperimentalWarning',
        path.join(import.meta.dirname, '..', 'src', 'cli', 'generate.ts'),
        '--mock',
        '--no-review',
        IDEA_QUOTED,
      ],
      { env: { ...process.env, RUNS_DIR: dir, DB_URL: '', LOG_LEVEL: 'silent' }, stdio: 'ignore' },
    );
    const [code] = await once(child, 'exit');
    expect(code).toBe(0);
    const spans = await readSpans(dir);
    expect(steps(spans, 'qc_final')).toHaveLength(1);
    expect(calls(spans)).toHaveLength(5);
  }, 60_000);
});
